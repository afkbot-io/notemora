"""Просмотр опубликованной страницы и обсуждение выбранного блока."""

import base64
from io import BytesIO
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from PIL import Image, ImageDraw
from pydantic import Field
from sqlalchemy.orm import Session

from .auth import Principal, authenticate, db_session, project_role, require_scope
from .catalog_access import project_catalog_access
from .models import Credential
from .review_schemas import Anchor, Context, CreateThread, Viewport
from .reviews import add_message, thread_json
from .schemas import Body, Wire
from .site_documents import stored_site_path
from .site_inspector import inspection_slot, render, source
from .sites import active_site

router = APIRouter(prefix="/api/v1/projects/{project_id}/sites/{site_id}")


class Page(Wire):
    version: int = Field(gt=0, le=2147483647)
    path: str = Field(default="/", max_length=1800)
    width: int = Field(default=1280, ge=320, le=1920)

    def viewport(self) -> Viewport:
        """Фиксирует размер окна для обеих версий."""
        return Viewport(width=self.width, height=800)


class Inspection(Page):
    before: int | None = Field(default=None, gt=0, le=2147483647)
    element_key: str | None = Field(default=None, min_length=1, max_length=1500)
    image: bool = False


class ElementComment(Page):
    element_key: str = Field(min_length=1, max_length=1500)
    request_id: UUID
    body: Body


def _open(
    request: Request,
    db: Session,
    user: Principal,
    project: str,
    site: str,
    page: Page,
    before: int | None = None,
    image: bool = False,
):
    """Проверяет доступ к каждой версии до запуска сценариев сайта."""
    project_catalog_access(db, user, project)
    require_scope(user, "comments:read")
    if image:
        require_scope(user, "screenshots:read")
    if stored_site_path(page.path) != page.path or (before and before >= page.version):
        raise HTTPException(422, "Проверьте путь и порядок версий")
    versions = [before, page.version] if before else [page.version]
    with inspection_slot() as folder:
        pages = [source(db, project, site, v, page.path, folder) for v in versions]
        db.rollback()
        result = render(pages, page.viewport().model_dump(), image)
    user = authenticate(request, db)
    project_catalog_access(db, user, project)
    for version in versions:
        current = active_site(db, site, version)
        if not current or current.project_id != project:
            raise HTTPException(404, "Версия недоступна")
    if not before:
        result["viewport"] = page.viewport().model_dump()
    return result


def _block(result: dict, key: str) -> dict:
    """Не привязывает сообщение к пропавшему или неоднозначному элементу."""
    if key == "html":
        return {
            "anchor": {"key": "html", "selector": "html", "label": "Страница", "x": 0.5, "y": 0.5},
            "key": "html",
            "kind": "Страница",
            "left": 0,
            "top": 0,
            "width": result["viewport"]["width"],
            "height": result["viewport"]["height"],
        }
    matches = [b for b in result["blocks"] if b["key"] == key]
    if len(matches) != 1:
        raise HTTPException(404, "Выберите элемент заново")
    return matches[0]


def _snapshot(result: dict, block: dict | None):
    """Выделяет выбранный блок на снимке в памяти."""
    data = base64.b64decode(result["image"], validate=True)
    if block and block["key"] != "html":
        image = Image.open(BytesIO(data))
        x, y = block["left"], block["top"]
        ImageDraw.Draw(image).rectangle(
            (x, y, x + block["width"], y + block["height"]), outline="#eb3554", width=3
        )
        stream = BytesIO()
        image.save(stream, format="PNG")
        data = stream.getvalue()
    return Response(data, media_type="image/png", headers={"Cache-Control": "no-store"})


@router.post("/inspect")
def inspect_site(
    request: Request,
    project_id: str,
    site_id: str,
    body: Inspection,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    """Возвращает элементы, различия или снимок без сохранения на сервере."""
    if body.before and (body.image or body.element_key):
        raise HTTPException(422, "Выберите один режим просмотра")
    result = _open(request, db, principal, project_id, site_id, body, body.before, body.image)
    if body.before:
        return result
    block = _block(result, body.element_key) if body.element_key else None
    if body.image:
        return _snapshot(result, block)
    blocks = [block] if block else result["blocks"]
    return {
        "version": body.version,
        "path": body.path,
        "elements": [
            {
                "key": b["key"],
                "label": b["anchor"]["label"],
                "kind": b["kind"],
                "bounds": [b[k] for k in ("left", "top", "width", "height")],
            }
            for b in blocks
        ],
    }


@router.post("/element-comments")
def comment_element(
    request: Request,
    project_id: str,
    site_id: str,
    body: ElementComment,
    principal: Principal = Depends(authenticate),
    db: Session = Depends(db_session),
):
    """Находит якорь в указанной версии и использует обычную ветку виджета."""
    require_scope(principal, "comments:write")
    result = _open(request, db, principal, project_id, site_id, body)
    block = _block(result, body.element_key)
    anchor = Anchor.model_validate(block["anchor"])
    if anchor.key != body.element_key:
        raise HTTPException(409, "Элемент изменился")
    site = active_site(db, site_id, body.version)
    context = Context(
        surface="site",
        page_key=body.path[:300],
        page_title=site.name[:300],
        build=f"v{body.version}",
        site_path=body.path,
        viewport=body.viewport(),
    )
    payload = CreateThread(
        request_id=body.request_id, body=body.body, context=context, anchor=anchor
    )
    role = project_role(db, principal, project_id)
    # Область действия только для одной операции. Токен не меняется и не сохраняется.
    scoped = Principal(
        user=principal.user,
        cookie=False,
        credential=Credential(
            kind="pat",
            user_id=principal.user.id,
            site_id=site_id,
            site_version=body.version,
            project_ids=[project_id],
            scopes=principal.credential.scopes,
            origin=request.app.state.settings.web_origin,
        ),
    )
    return thread_json(db, add_message(db, project_id, scoped, payload), principal, role)
