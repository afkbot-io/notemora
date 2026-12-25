"""Идемпотентная публикация релиза в пределах истории одного проекта."""

import hashlib
import json
import re
from dataclasses import dataclass

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import PublishedSite, PublishedSiteVersion


@dataclass(frozen=True)
class Release:
    key: str | None = None
    tag: str | None = None
    digest: str | None = None

    @classmethod
    def from_upload(
        cls, key: str | None, tag: str | None, files: dict[str, bytes], metadata: tuple
    ):
        """Сравнивает имена и содержимое файлов без зависимости от порядка и времени ZIP."""
        if tag is not None and not re.fullmatch(r"[a-zA-Z0-9._:/+-]{1,80}", tag):
            raise HTTPException(422, "Недопустимый тег релиза")
        if key is None:
            return cls(tag=tag)
        if not re.fullmatch(r"[a-zA-Z0-9._:/-]{1,160}", key):
            raise HTTPException(422, "Недопустимый ключ публикации")
        manifest = [(name, hashlib.sha256(files[name]).hexdigest()) for name in sorted(files)]
        encoded = json.dumps((tag, metadata, manifest), ensure_ascii=False).encode()
        return cls(key, tag, hashlib.sha256(encoded).hexdigest())

    def replay(self, db: Session, project_id: str, site_id: str | None):
        """Блокировка каталога исключает две записи с одним ключом при гонке CI."""
        if not self.key:
            return None
        row = db.execute(
            select(PublishedSite, PublishedSiteVersion)
            .join(PublishedSiteVersion)
            .where(
                PublishedSite.project_id == project_id, PublishedSiteVersion.request_key == self.key
            )
        ).one_or_none()
        if row is None:
            return None
        site, version = row
        if (
            not site.active()
            or (site_id and site_id != site.id)
            or version.request_digest != self.digest
        ):
            raise HTTPException(409, "Этот ключ уже использован для другой публикации")
        return site, version
