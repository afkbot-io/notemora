"""Версии приватных сайтов, проверка ZIP и адресация и границы доступа."""

import io
import re
import stat
import zlib
from datetime import datetime, timedelta
from html.parser import HTMLParser
from zipfile import ZIP_DEFLATED, ZIP_STORED, BadZipFile, ZipFile

from fastapi import HTTPException
from sqlalchemy import delete, exists, or_, select
from sqlalchemy.orm import Session

from .config import Settings
from .models import Comment, Credential, PublishedSite, PublishedSiteFile, SiteArchiveUpload, Thread
from .time import utcnow

MAX_ARCHIVE = 8 * 1024 * 1024
MAX_EXPANDED = 24 * 1024 * 1024
MAX_ENTRIES = 512
MAX_SITES = 10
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


def active_site(db: Session, site_id: str) -> PublishedSite | None:
    site = db.get(PublishedSite, site_id)
    return site if site and site.expires_at > utcnow() else None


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
                if (
                    len(path.encode()) > 512
                    or "\\" in path
                    or any(ord(char) < 32 or ord(char) == 127 for char in path)
                    or any(part in {"", ".", ".."} for part in parts)
                    or parts[0].lower() == SITE_PREFIX[1:]
                    or path in seen
                    or mode not in {0, stat.S_IFDIR if entry.is_dir() else stat.S_IFREG}
                ):
                    raise HTTPException(
                        422, "В ZIP есть повторяющиеся или недопустимые пути либо ссылки"
                    )
                if entry.flag_bits & 1:
                    raise HTTPException(422, "Удалите пароль с ZIP-архива")
                if entry.compress_type not in {ZIP_DEFLATED, ZIP_STORED}:
                    raise HTTPException(422, "Для ZIP подходят методы Store и Deflate")
                seen.add(path)
                if parts[0] == "__MACOSX" or parts[-1] == ".DS_Store":
                    continue
                if any(
                    part.casefold() in {".git", ".env", ".npmrc"}
                    or part.casefold().startswith(".env.")
                    for part in parts
                ):
                    raise HTTPException(422, "Удалите из сборки .env, .npmrc и файлы Git")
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
                if path.lower().endswith((".html", ".htm")):
                    parser = SiteMarkup(convert_charrefs=False)
                    parser.feed(content.decode("utf-8-sig"))
                    parser.close()
                files[path] = content
    except UnicodeError as error:
        raise HTTPException(422, "Сохраните HTML и имена файлов в UTF-8") from error
    except (BadZipFile, EOFError, OSError, RuntimeError, ValueError, zlib.error) as error:
        raise HTTPException(422, "ZIP повреждён. Соберите архив заново") from error
    if "index.html" not in files:
        raise HTTPException(422, "В корне ZIP должен быть index.html")
    if any(
        any("/".join(parts[:index]) in files for index in range(1, len(parts)))
        for parts in (path.split("/") for path in seen)
    ):
        raise HTTPException(422, "В ZIP совпадают имена папки и файла")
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
                    exists().where(PublishedSiteFile.site_id == PublishedSite.id),
                    ~has_site_history(now),
                ),
            )
            .limit(MAX_SITES)
            .with_for_update(skip_locked=True)
        )
    )
    if expired:
        db.execute(delete(PublishedSiteFile).where(PublishedSiteFile.site_id.in_(expired)))
        db.execute(
            delete(PublishedSite).where(PublishedSite.id.in_(expired), ~has_site_history(now))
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
