"""Версии приватных сайтов, проверка ZIP и адресация и границы доступа."""

import io
import re
import stat
import zlib
from base64 import b64decode
from binascii import Error as Base64Error
from datetime import datetime, timedelta
from html.parser import HTMLParser
from typing import Literal
from zipfile import ZIP_DEFLATED, ZIP_STORED, BadZipFile, ZipFile

from fastapi import HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import delete, exists, or_, select, tuple_
from sqlalchemy.orm import Session

from .config import Settings
from .models import (
    Comment,
    Credential,
    PublishedSite,
    PublishedSiteVersion,
    SiteArchiveUpload,
    Thread,
)
from .time import utcnow

MAX_ARCHIVE = 8 * 1024 * 1024
MAX_FILES_BODY = 12 * 1024 * 1024
MAX_EXPANDED = 24 * 1024 * 1024
MAX_ENTRIES = 512
MAX_SITES = 10
MAX_DURATION_DAYS = 3650
DEFAULT_DURATION_DAYS = 30
SITE_TTL = timedelta(days=30)
SITE_PREFIX = "/__notemora"
SANDBOX_REVIEW_PATH = re.compile(
    r"/api/v1/projects/[0-9a-f-]{36}/(?:session|threads(?:/[0-9a-f-]+(?:/comments)?)?|"
    r"comments/[0-9a-f-]+(?:/status)?|attachments(?:/[0-9a-f-]+)?)"
)


def sandbox_review_path(path: str) -> bool:
    """Разрешает из sandbox только API для обсуждений и сессии виджета."""
    return path == "/api/auth/widget-session" or SANDBOX_REVIEW_PATH.fullmatch(path) is not None


def cabinet_site_url(settings: Settings, site_id: str) -> str:
    return f"{settings.web_origin}/sites/{site_id}/"


def active_publication(now: datetime):
    return or_(PublishedSite.expires_at.is_(None), PublishedSite.expires_at > now)


def active_site(db: Session, site_id: str, version: int | None = None) -> PublishedSite | None:
    site = db.get(PublishedSite, site_id)
    if not site or not site.active():
        return None
    # За время жизни сессии текущая сборка могла стать архивной.
    if version is not None and version != site.version:
        build = db.get(PublishedSiteVersion, (site_id, version))
        if not build or build.published_at <= utcnow() - SITE_TTL:
            return None
    return site


def has_site_history(now: datetime):
    """Сохраняет фильтр сайта, пока в обсуждении есть хотя бы один живой комментарий."""
    return exists(
        select(Comment.id)
        .join(Thread)
        .where(
            Comment.expires_at > now,
            Thread.project_id == PublishedSite.project_id,
            Thread.surface == "site",
            Thread.context["siteId"].as_string() == PublishedSite.id,
        )
    )


class SiteMarkup(HTMLParser):
    """Проверяет конструкцию HTML, способную выключить встроенный виджет."""

    CDATA_CONTENT_ELEMENTS = (
        "script",
        "style",
        "textarea",
        "title",
        "xmp",
        "iframe",
        "noembed",
        "noframes",
    )

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "frameset":
            raise HTTPException(422, "Вместо устаревшего frameset используйте страницу с body")
        if tag == "meta" and any(
            name == "http-equiv" and (value or "").strip().casefold() == "content-security-policy"
            for name, value in attrs
        ):
            raise HTTPException(422, "Удалите meta CSP из HTML: политика задаётся на хостинге")


class PublishFile(BaseModel):
    path: str = Field(max_length=512)
    content: str
    encoding: Literal["utf8", "base64"] = "utf8"


def check_site_path(path: str, seen: set[str]) -> None:
    parts = path.split("/")
    if (
        len(path.encode()) > 512
        or "\\" in path
        or any(ord(char) < 32 or ord(char) == 127 for char in path)
        or any(part in {"", ".", ".."} for part in parts)
        or parts[0].lower() == SITE_PREFIX[1:]
        or path in seen
    ):
        raise HTTPException(422, "В сборке есть повторяющиеся или недопустимые пути")
    seen.add(path)


def check_private_file(parts: list[str]) -> None:
    if any(
        part.casefold() in {".git", ".env", ".npmrc"} or part.casefold().startswith(".env.")
        for part in parts
    ):
        raise HTTPException(422, "Удалите из сборки .env, .npmrc и файлы Git")


def check_markup(path: str, content: bytes) -> None:
    if path.lower().endswith((".html", ".htm")):
        parser = SiteMarkup(convert_charrefs=False)
        parser.feed(content.decode("utf-8-sig"))
        parser.close()


def check_site_layout(files: dict[str, bytes], paths: set[str], missing_index: str) -> None:
    if "index.html" not in files:
        raise HTTPException(422, missing_index)
    if any(
        any("/".join(parts[:index]) in files for index in range(1, len(parts)))
        for parts in (path.split("/") for path in paths)
    ):
        raise HTTPException(422, "В сборке совпадают имена папки и файла")


def load_site_files(entries: list[PublishFile]) -> dict[str, bytes]:
    """Декодирует файлы, присланные одним запросом JSON."""
    files: dict[str, bytes] = {}
    seen: set[str] = set()
    total = 0
    try:
        for entry in entries:
            check_site_path(entry.path, seen)
            check_private_file(entry.path.split("/"))
            if entry.encoding == "base64":
                try:
                    content = b64decode(entry.content, validate=True)
                except (Base64Error, ValueError) as error:
                    raise HTTPException(422, "Файл содержит некорректный Base64") from error
            else:
                content = entry.content.encode()
            total += len(content)
            if total > MAX_ARCHIVE:
                raise HTTPException(413, "Суммарный размер файлов должен быть не больше 8 МиБ")
            check_markup(entry.path, content)
            files[entry.path] = content
    except UnicodeError as error:
        raise HTTPException(422, "Сохраните HTML и имена файлов в UTF-8") from error
    check_site_layout(files, seen, "В корне сборки должен быть index.html")
    return files


def unpack_site(raw: bytes) -> dict[str, bytes]:
    """Читает только обычные файлы в память, проверяет пути и общий размер распаковки."""
    if len(raw) > MAX_ARCHIVE:
        raise HTTPException(413, "ZIP должен быть не больше 8 МиБ")
    if not raw.startswith((b"PK\x03\x04", b"PK\x05\x06")):
        raise HTTPException(415, "Поддерживаются только ZIP-архивы")
    files: dict[str, bytes] = {}
    seen: set[str] = set()
    total = 0
    try:
        with ZipFile(io.BytesIO(raw)) as archive:
            entries = archive.infolist()
            if len(entries) > MAX_ENTRIES:
                raise HTTPException(413, "В ZIP допускается до 512 файлов и папок")
            for entry in entries:
                path = entry.orig_filename.removesuffix("/")
                parts = path.split("/")
                mode = stat.S_IFMT(entry.external_attr >> 16)
                check_site_path(path, seen)
                if mode not in {0, stat.S_IFDIR if entry.is_dir() else stat.S_IFREG}:
                    raise HTTPException(422, "Удалите ссылки и специальные файлы из ZIP")
                if entry.flag_bits & 1:
                    raise HTTPException(422, "Удалите пароль с ZIP-архива")
                if entry.compress_type not in {ZIP_DEFLATED, ZIP_STORED}:
                    raise HTTPException(422, "Для ZIP подходят методы Store и Deflate")
                if parts[0] == "__MACOSX" or parts[-1] == ".DS_Store":
                    continue
                check_private_file(parts)
                if entry.is_dir():
                    if entry.file_size:
                        raise ValueError("В папке ZIP есть неожиданные данные")
                    continue
                total += entry.file_size
                if entry.file_size > MAX_ARCHIVE or total > MAX_EXPANDED:
                    raise HTTPException(413, "Лимит распаковки 24 МиБ, один файл до 8 МиБ")
                with archive.open(entry) as source:
                    content = source.read(entry.file_size + 1)
                if len(content) != entry.file_size:
                    raise ValueError("Неверный размер файла")
                check_markup(path, content)
                files[path] = content
    except UnicodeError as error:
        raise HTTPException(422, "Сохраните HTML и имена файлов в UTF-8") from error
    except (BadZipFile, EOFError, OSError, RuntimeError, ValueError, zlib.error) as error:
        raise HTTPException(422, "ZIP повреждён. Соберите архив заново") from error
    check_site_layout(files, seen, "В корне ZIP должен быть index.html")
    return files


def purge_sites(db: Session) -> None:
    """Удаляет истёкшие файлы пачками, удерживая блокировки при смене версии."""
    now = utcnow()
    expired = list(
        db.scalars(
            select(PublishedSite.id)
            .where(
                PublishedSite.expires_at <= now,
                or_(
                    exists().where(PublishedSiteVersion.site_id == PublishedSite.id),
                    ~has_site_history(now),
                ),
            )
            .limit(MAX_SITES)
            .with_for_update(skip_locked=True)
        )
    )
    if expired:
        db.execute(delete(PublishedSiteVersion).where(PublishedSiteVersion.site_id.in_(expired)))
        db.execute(
            delete(PublishedSite).where(PublishedSite.id.in_(expired), ~has_site_history(now))
        )
    expired_versions = (
        select(PublishedSiteVersion.site_id, PublishedSiteVersion.version)
        .where(
            PublishedSiteVersion.published_at <= now - SITE_TTL,
            ~exists().where(
                PublishedSite.id == PublishedSiteVersion.site_id,
                PublishedSite.version == PublishedSiteVersion.version,
            ),
        )
        .order_by(PublishedSiteVersion.published_at)
        .limit(MAX_SITES)
        .with_for_update(skip_locked=True)
    )
    db.execute(
        delete(PublishedSiteVersion).where(
            tuple_(PublishedSiteVersion.site_id, PublishedSiteVersion.version).in_(expired_versions)
        )
    )
    db.execute(
        delete(Credential).where(Credential.site_id.is_not(None), Credential.expires_at <= now)
    )
    expired_uploads = (
        select(SiteArchiveUpload.id)
        .where(SiteArchiveUpload.expires_at <= now)
        .limit(50)
        .with_for_update(skip_locked=True)
    )
    db.execute(delete(SiteArchiveUpload).where(SiteArchiveUpload.id.in_(expired_uploads)))
    db.commit()
