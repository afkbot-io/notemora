"""Явная локальная проверка через HTTPS и Nginx. Требуются nginx и openssl в PATH."""

import socket
import ssl
import subprocess
import threading
import time
from urllib.parse import parse_qs, urlsplit

import httpx
import uvicorn
from review_platform.site_documents import VIEW_PARAM, content_path

from .test_sites import archive, publish


def test_proxy_public_and_private_versions(api, project, tmp_path):
    """Проверяет реальные заголовки, замену сборки, старую сессию и отзыв за прокси."""
    _, app = api
    with socket.socket() as reserve:
        reserve.bind(("127.0.0.1", 0))
        port = reserve.getsockname()[1]
    origin = f"https://127.0.0.1:{port}"
    app.state.settings.web_origin = origin
    app.state.settings.cookie_secure = True
    cert = tmp_path / "cert.pem"
    subprocess.run(
        [
            "openssl",
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-days",
            "1",
            "-subj",
            "/CN=localhost",
            "-addext",
            "subjectAltName=IP:127.0.0.1",
            "-keyout",
            str(tmp_path / "key.pem"),
            "-out",
            str(cert),
        ],
        check=True,
        stderr=subprocess.DEVNULL,
    )
    tls = ssl.create_default_context(cafile=str(cert))
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        proxy_config = tmp_path / "nginx.conf"
        proxy_config.write_text(f"""daemon off;
master_process off;
error_log stderr warn;
pid {tmp_path}/nginx.pid;
events {{}}
http {{
access_log off;
client_body_temp_path {tmp_path}/body;
proxy_temp_path {tmp_path}/proxy;
fastcgi_temp_path {tmp_path}/fastcgi;
uwsgi_temp_path {tmp_path}/uwsgi;
scgi_temp_path {tmp_path}/scgi;
server {{
 listen 127.0.0.1:{port} ssl;
 ssl_certificate {cert};
 ssl_certificate_key {tmp_path}/key.pem;
 location / {{
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_pass http://127.0.0.1:{listener.getsockname()[1]};
 }}
}}
}}""")
        server = uvicorn.Server(uvicorn.Config(app, lifespan="off", log_level="error"))
        runner = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        runner.start()
        proxy = subprocess.Popen(
            ["nginx", "-p", str(tmp_path), "-e", "stderr", "-c", str(proxy_config)]
        )
        try:
            with (
                httpx.Client(
                    base_url=origin, headers={"Origin": origin}, verify=tls, trust_env=False
                ) as client,
                httpx.Client(base_url=origin, verify=tls, trust_env=False) as public,
            ):
                for _ in range(100):
                    assert proxy.poll() is None
                    try:
                        if client.get("/healthz").is_success:
                            break
                    except httpx.TransportError:
                        pass
                    time.sleep(0.05)
                result = client.post(
                    "/api/auth/login",
                    json={"email": "owner@example.test", "password": "Synthetic-test-password-42"},
                )
                client.headers["X-CSRF-Token"] = result.json()["csrfToken"]
                site = publish(client, project).json()
                path = f"/api/v1/projects/{project['id']}/sites/{site['id']}"
                old = client.post(
                    "/api/site-access/sandbox", json={"siteId": site["id"], "version": 1}
                ).json()["url"]
                assert public.get(old).status_code == 401
                url = client.patch(path, json={"public": True}).json()["publicUrl"]
                prefix = content_path(parse_qs(urlsplit(url).query)[VIEW_PARAM][0])
                asset = prefix + "assets/app.js"
                assert public.get(asset).text == "void 0;"
                assert public.get(prefix + "__notemora/widget.js").status_code == 404
                before = public.get(url)
                assert "no-store" in before.headers["cache-control"]
                assert "sandbox" in before.headers["content-security-policy"]
                assert "Бета" in before.text
                assert publish(
                    client,
                    project,
                    archive(**{"index.html": "Версия два", "assets/app.js": "void 2;"}),
                    site_id=site["id"],
                ).is_success
                assert "Версия два" in public.get(url).text
                assert public.get(asset).text == "void 2;"
                assert "Бета" in client.get(old).text
                assert client.patch(path, json={"public": False}).is_success
                assert public.get(asset).status_code == public.get(url).status_code == 401
                assert client.delete(path).is_success
                assert client.get(old).status_code == 404
        finally:
            proxy.terminate()
            proxy.wait(timeout=5)
            server.should_exit = True
            runner.join(timeout=5)
