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
from .site_quotas import (
    MAX_ARCHIVE_MIB,
    MAX_JSON_BYTES,
    MAX_JSON_FILES,
    MIB,
    SiteQuotas,
    history_live,
)
from .site_quotas import active_publication as active_publication
from .time import utcnow

MAX_ARCHIVE = MAX_ARCHIVE_MIB * MIB
MAX_FILES_BODY = 12 * 1024 * 1024
PURGE_BATCH = 10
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


def active_site(db: Session, site_id: str, version: int | None = None) -> PublishedSite | None:
    site = db.get(PublishedSite, site_id)
    if not site or not site.active():
        return None
    # За время жизни сессии текущая сборка могла стать архивной.
    if version is not None and version != site.version:
        build = db.get(PublishedSiteVersion, (site_id, version))
        if not build or (
            build.retention_days
            and build.published_at <= utcnow() - timedelta(days=build.retention_days)
        ):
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


def load_site_files(
    entries: list[PublishFile], limits: SiteQuotas | None = None
) -> dict[str, bytes]:
    """Декодирует файлы, присланные одним запросом JSON."""
    limits = limits or SiteQuotas()
    files: dict[str, bytes] = {}
    seen: set[str] = set()
    total = 0
    if len(entries) > min(MAX_JSON_FILES, limits.max_entries):
        raise HTTPException(413, "Слишком много файлов для проекта")
    bound = min(MAX_JSON_BYTES, limits.max_archive_mib * MIB, limits.max_expanded_mib * MIB)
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
            if total > bound or len(content) > limits.max_file_mib * MIB:
                raise HTTPException(413, "Превышен размер файла или всей сборки проекта")
            check_markup(entry.path, content)
            files[entry.path] = content
    except UnicodeError as error:
        raise HTTPException(422, "Сохраните HTML и имена файлов в UTF-8") from error
    check_site_layout(files, seen, "В корне сборки должен быть index.html")
    return files


def unpack_site(raw: bytes, limits: SiteQuotas | None = None) -> dict[str, bytes]:
    """Читает только обычные файлы в память, проверяет пути и общий размер распаковки."""
    limits = limits or SiteQuotas()
    if len(raw) > limits.max_archive_mib * MIB:
        raise HTTPException(413, f"ZIP должен быть не больше {limits.max_archive_mib} МиБ")
    if not raw.startswith((b"PK\x03\x04", b"PK\x05\x06")):
        raise HTTPException(415, "Поддерживаются только ZIP-архивы")
    files: dict[str, bytes] = {}
    seen: set[str] = set()
    total = 0
    try:
        with ZipFile(io.BytesIO(raw)) as archive:
            entries = archive.infolist()
            if len(entries) > limits.max_entries:
                raise HTTPException(
                    413, f"В ZIP допускается до {limits.max_entries} файлов и папок"
                )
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
                if (
                    entry.file_size > limits.max_file_mib * MIB
                    or total > limits.max_expanded_mib * MIB
                ):
                    raise HTTPException(
                        413,
                        f"Лимит распаковки {limits.max_expanded_mib} МиБ, один файл до {limits.max_file_mib} МиБ",
                    )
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
            .limit(PURGE_BATCH)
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
            ~history_live(now),
            ~exists().where(
                PublishedSite.id == PublishedSiteVersion.site_id,
                PublishedSite.version == PublishedSiteVersion.version,
            ),
        )
        .order_by(PublishedSiteVersion.published_at)
        .limit(PURGE_BATCH)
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
