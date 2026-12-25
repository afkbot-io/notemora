"""Проверка сборок во временном браузере без сессии кабинета."""

import base64
import json
import mimetypes
import os
import signal
import subprocess
import sys
import tempfile
from pathlib import Path
from threading import BoundedSemaphore
from urllib.parse import unquote, urlsplit

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import PublishedSiteFile, PublishedSiteVersion
from .site_assets import site_document
from .sites import active_site

_slots = BoundedSemaphore(2)


def source(db: Session, project: str, site_id: str, version: int, path: str) -> dict:
    """Читает только файлы доступной версии, не принимает внешние адреса."""
    site = active_site(db, site_id, version)
    if not site or site.project_id != project:
        raise HTTPException(404, "Версия сайта недоступна")
    build = db.get(PublishedSiteVersion, (site_id, version))
    document, redirect = site_document(db, build, unquote(urlsplit(path).path).lstrip("/"))
    if redirect:
        raise HTTPException(422, "Добавьте / в конце пути каталога")
    if not document:
        raise HTTPException(404, "Страница недоступна")
    files = {}
    for file in db.scalars(
        select(PublishedSiteFile).where(
            PublishedSiteFile.site_id == site_id, PublishedSiteFile.version == version
        )
    ):
        files["/" + file.path] = {
            "type": mimetypes.guess_type(file.path)[0] or "application/octet-stream",
            "data": base64.b64encode(file.content).decode(),
        }
    return {"target": path, "document": files["/" + document.path]["data"], "files": files}


def _environment(home: str) -> dict[str, str]:
    """Не передаёт браузеру секреты приложения и доступ к профилю пользователя."""
    cache = "Library/Caches" if sys.platform == "darwin" else ".cache"
    sdk = Path("packages/sdk/dist")
    env = {
        "PATH": os.environ["PATH"],
        "HOME": home,
        "TMPDIR": home,
        "PLAYWRIGHT_BROWSERS_PATH": os.getenv(
            "PLAYWRIGHT_BROWSERS_PATH", str(Path.home() / cache / "ms-playwright")
        ),
        "REVIEW_INSPECT_SDK": str(sdk if sdk.is_dir() else Path("apps/web/dist/sdk")),
    }
    if Path("/usr/bin/chromium").is_file():
        env["REVIEW_INSPECT_BROWSER"] = "/usr/bin/chromium"
    return env


def render(pages: list[dict], viewport: dict, image: bool) -> dict:
    """Ограничивает число браузеров, время работы и срок жизни временных файлов."""
    if not _slots.acquire(blocking=False):
        raise HTTPException(429, "Все браузеры заняты. Повторите позже")
    try:
        with tempfile.TemporaryDirectory() as home:
            with subprocess.Popen(
                ["node", "--experimental-strip-types", "scripts/inspect-site.mjs"],
                env=_environment(home),
                start_new_session=True,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
            ) as process:
                try:
                    output, _ = process.communicate(
                        json.dumps(dict(pages=pages, viewport=viewport, image=image)).encode(),
                        timeout=14,
                    )
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    raise HTTPException(504, "Превышено время открытия страницы") from None
                if process.returncode:
                    raise HTTPException(503, "Не удалось открыть страницу в изолированном браузере")
                return json.loads(output)
    except (OSError, ValueError) as exc:
        raise HTTPException(503, "Браузер недоступен") from exc
    finally:
        _slots.release()
