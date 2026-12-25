"""Миниатюры обложек без запуска HTML или скриптов загружаемого сайта."""

from io import BytesIO

from PIL import Image, ImageOps
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from .models import PublishedSiteFile, PublishedSiteVersion

COVER_NAMES = tuple(f"notemora-cover.{suffix}" for suffix in ("webp", "png", "jpg", "jpeg"))


def gallery_cover(files: dict[str, bytes]) -> tuple[str | None, bytes | None]:
    """Выбирает первый допустимый растр и ограничивает размер декодируемого изображения."""
    for name in COVER_NAMES:
        if name not in files:
            continue
        try:
            with Image.open(BytesIO(files[name]), formats=("PNG", "WEBP", "JPEG")) as image:
                if image.width * image.height > 20_000_000:
                    continue
                image.thumbnail((640, 480), Image.Resampling.LANCZOS)
                thumb = ImageOps.exif_transpose(image)
                thumb.thumbnail((640, 480))
                output = BytesIO()
                thumb.convert("RGBA" if image.has_transparency_data else "RGB").save(
                    output, "WEBP", quality=78
                )
                return name, output.getvalue()
        except (OSError, ValueError, Image.DecompressionBombError, SyntaxError):
            continue
    return None, None


def legacy_thumbnail(db: Session, site_id: str, version: int, name: str) -> bytes | None:
    """Заполняет кеш старой версии, не меняя срок публикации и порядок карточек."""
    if name not in COVER_NAMES:
        return None
    content = db.scalar(
        select(PublishedSiteFile.content).where(
            PublishedSiteFile.site_id == site_id,
            PublishedSiteFile.version == version,
            PublishedSiteFile.path == name,
        )
    )
    if not content:
        return None
    _, image = gallery_cover({name: content})
    if image:
        db.execute(
            update(PublishedSiteVersion)
            .where(
                PublishedSiteVersion.site_id == site_id,
                PublishedSiteVersion.version == version,
                PublishedSiteVersion.thumbnail.is_(None),
            )
            .values(thumbnail=image)
        )
        db.commit()
    return image
