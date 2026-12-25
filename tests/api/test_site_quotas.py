"""Проверки проектных квот, срока жизни архивов и повторов CI."""

from datetime import timedelta
from os import urandom

from review_platform.models import PublishedSiteFile, PublishedSiteVersion
from review_platform.sites import active_site, purge_sites
from review_platform.time import utcnow
from sqlalchemy.orm import Session

from .test_sites import archive, new_user, publish


def endpoint(project):
    return f"/api/v1/projects/{project['id']}/site-quotas"


def configure(client, project, **values):
    url = endpoint(project)
    result = client.put(url, json=values)
    assert result.status_code == 200, result.text
    return result.json()


def test_policy_is_scoped_and_only_project_admin_can_change_it(api, project):
    client, app = api
    url = endpoint(project)
    defaults = client.get(url).json()
    assert defaults["maxArchiveMiB"] == 8 and defaults["maxSites"] == 10
    assert defaults["versionDays"] == 30 and defaults["maxVersions"] == 0
    assert defaults["usedBytes"] == defaults["activeSites"] == 0
    member, _ = new_user(client, app, "quota@example.test")
    assert member.get(url).status_code == 404
    client.post(
        f"/api/projects/{project['id']}/members",
        json={"email": "quota@example.test", "role": "member"},
    ).raise_for_status()
    assert member.get(url).status_code == 200
    assert member.put(url, json={"maxSites": 100}).status_code == 403
    for data in (
        {"maxSites": True},
        {"maxVersions": -1},
        {"versionDays": -1},
        {"maxEntries": 0},
        {"maxArchiveMiB": 10000},
        {"usedBytes": 0},
        {"maxSites": None},
    ):
        assert client.put(url, json=data).status_code == 422
    configure(client, project, maxSites=1, maxEntries=1, maxFileMiB=1)
    assert publish(client, project).status_code == 413
    other = client.post("/api/projects", json={"name": "Другой"}).json()
    assert publish(client, other).status_code == 201
    assert publish(client, project, archive(**{"index.html": "x"})).status_code == 201
    assert publish(client, project, archive(**{"index.html": "x"})).status_code == 409
    assert client.get(url).json()["usedBytes"] == 1


def test_zip_and_files_respect_limits_and_replace_rolls_back(api, project):
    client, _ = api
    base = endpoint(project).replace("site-quotas", "sites")
    big = archive(**{"index.html": "x", "app.js": urandom(8 * 1024 * 1024)})
    assert publish(client, project, big).status_code == 413
    configure(client, project, maxArchiveMiB=10, maxFileMiB=9)
    site = publish(client, project, big).json()
    assert site["version"] == 1
    configure(client, project, maxExpandedMiB=2, maxFileMiB=1, maxArchiveMiB=1)
    assert publish(client, project, archive(**{"index.html": "a" * 1048577})).status_code == 413
    assert (
        publish(
            client, project, archive(**{"index.html": "a" * 1048576, "b": "b" * 1048576, "c": "x"})
        ).status_code
        == 413
    )
    assert (
        client.post(
            base + "/files",
            json={"name": "x", "files": [{"path": "index.html", "content": "a" * 1048577}]},
        ).status_code
        == 413
    )
    assert client.put(endpoint(project), json={"maxStorageMiB": 1}).status_code == 409
    configure(client, project, maxVersions=1)
    assert publish(client, project, archive(**{"index.html": "ab"}), site["id"]).status_code == 200
    configure(client, project, maxStorageMiB=1, maxVersions=2)
    assert (
        publish(client, project, archive(**{"index.html": "a" * 1048576}), site["id"]).status_code
        == 409
    )
    assert client.get(base).json()[0]["version"] == 2
    assert client.get(endpoint(project)).json()["usedBytes"] == 2
    configure(client, project, maxVersions=1)
    assert (
        publish(client, project, archive(**{"index.html": "a" * 1048576}), site["id"]).status_code
        == 200
    )


def test_versions_pruned_on_write_and_on_confirmed_policy_change(api, project):
    client, app = api
    configure(client, project, versionDays=0, maxVersions=2)
    site = publish(client, project, durationDays="0").json()
    url = endpoint(project).replace("site-quotas", "sites/") + site["id"]
    for _ in range(2):
        publish(client, project, site_id=site["id"]).raise_for_status()
    with Session(app.state.engine) as db:
        assert db.get(PublishedSiteFile, (site["id"], 1, "index.html")) is None
        db.get(PublishedSiteVersion, (site["id"], 2)).published_at = utcnow() - timedelta(days=400)
        db.commit()
        purge_sites(db)
        assert active_site(db, site["id"], 2)
    versions = client.get(url + "/versions").json()["versions"]
    assert [v["version"] for v in versions] == [3, 2]
    assert all(v["expiresAt"] is None for v in versions)
    rejected = client.put(endpoint(project), json={"versionDays": 2})
    assert rejected.status_code == 409 and rejected.headers["X-Notemora-Prune"] == "1"
    stale = client.put(endpoint(project) + "?allowPrune=true&pruneLimit=0", json={"versionDays": 2})
    assert stale.status_code == 409
    assert len(client.get(url + "/versions").json()["versions"]) == 2
    client.put(endpoint(project) + "?allowPrune=true", json={"versionDays": 2}).raise_for_status()
    assert len(client.get(url + "/versions").json()["versions"]) == 1
    with Session(app.state.engine) as db:
        assert active_site(db, site["id"], 2) is None
    publish(client, project, site_id=site["id"]).raise_for_status()
    assert client.put(endpoint(project), json={"maxVersions": 1}).status_code == 409
    client.put(endpoint(project) + "?allowPrune=true", json={"maxVersions": 1}).raise_for_status()
    assert client.get(url + "/diff?before=3&after=4").status_code == 404


def test_version_clock_applies_to_read_and_cleanup(api, project):
    client, app = api
    configure(client, project, versionDays=1)
    site = publish(client, project, durationDays="0").json()
    publish(client, project, site_id=site["id"]).raise_for_status()
    with Session(app.state.engine) as db:
        for i in [1, 2]:
            db.get(PublishedSiteVersion, (site["id"], i)).published_at = utcnow() - timedelta(
                days=2
            )
        db.commit()
        assert active_site(db, site["id"], 1) is None
        assert active_site(db, site["id"], 2)
        purge_sites(db)
        assert db.get(PublishedSiteVersion, (site["id"], 1)) is None
        assert db.get(PublishedSiteVersion, (site["id"], 2))


def test_ci_key_and_release_tag(api, project):
    client, _ = api
    base = endpoint(project).replace("site-quotas", "sites")

    def send(url, key, body="demo"):
        return client.request(
            "POST" if url == base else "PUT",
            url,
            headers={"Idempotency-Key": key, "X-Release-Tag": "web-v1.2.3"},
            files={"file": ("dist.zip", archive(**{"index.html": body}), "application/zip")},
            data={"name": "Демо", "spa": "true"},
        )

    assert send(base, "bad key").status_code == 422
    site = send(base, "init").json()
    assert send(base, "init").json()["id"] == site["id"]
    url = base + "/" + site["id"]
    assert send(url, "release").json()["version"] == 2
    assert send(url, "release").json()["version"] == 2
    assert send(url, "release", "changed").status_code == 409
    assert send(url, "next", "changed").json()["version"] == 3
    assert send(url, "release").json()["version"] == 2
    versions = client.get(url + "/versions").json()["versions"]
    assert len(versions) == 3
    assert versions[1]["releaseTag"] == "web-v1.2.3"


def test_ci_requires_private_destination(api, project):
    client, _ = api
    site = publish(client, project).json()
    url = f"/api/v1/projects/{project['id']}/sites/{site['id']}"
    client.patch(url, json={"public": True}).raise_for_status()

    def send():
        return client.put(
            url,
            headers={"X-Require-Private": "true"},
            files={"file": ("dist.zip", archive(**{"index.html": "x"}), "application/zip")},
            data={"name": "Демо"},
        )

    assert send().status_code == 409
    client.patch(url, json={"public": False}).raise_for_status()
    assert send().json()["version"] == 2


def test_concurrent_retries_increment_once(api, project):
    """Два исполнителя CI одновременно доставляют один релиз."""
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    client, _ = api
    site = publish(client, project).json()
    url = f"/api/v1/projects/{project['id']}/sites/{site['id']}"
    wait = Barrier(2, timeout=10)
    build = archive(**{"index.html": "demo"})

    def release():
        wait.wait()
        return (
            client.put(
                url,
                headers={"Idempotency-Key": "gitlab-42-web-v2"},
                files={"file": ("dist.zip", build, "application/zip")},
                data={"name": "Демо"},
            )
            .raise_for_status()
            .json()["version"]
        )

    with ThreadPoolExecutor(max_workers=2) as workers:
        futures = [workers.submit(release) for _ in range(2)]
        assert [f.result() for f in futures] == [2, 2]
    assert len(client.get(url + "/versions").json()["versions"]) == 2
