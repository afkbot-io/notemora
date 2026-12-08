"""Подготавливает HTML и локальные ресурсы для документа с непрозрачным origin."""

import re
from html import escape
from html.parser import HTMLParser
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit, urlunsplit

VIEW_PARAM = "__notemora_view"
CONTENT_PREFIX = "/__notemora/content/"
LEGACY_WIDGET = '<script type="module" src="/__notemora/widget.js"></script>'
CSS_URL = re.compile(
    r"""(url\(\s*)(["']?)(/[^/"'\s)][^"'\s)]*)\2|(\@import\s+)(["'])(/[^/"']+)\5""", re.I
)
RESOURCE_REL = {"stylesheet", "modulepreload", "preload", "icon", "manifest", "mask-icon"}
RESOURCE_ATTRIBUTES = {
    "audio": {"src"},
    "embed": {"src"},
    "img": {"src"},
    "input": {"src"},
    "link": {"href"},
    "object": {"data"},
    "script": {"src"},
    "source": {"src"},
    "track": {"src"},
    "video": {"src", "poster"},
    "image": {"href", "xlink:href"},
    "use": {"href", "xlink:href"},
}


def content_path(view_id: str) -> str:
    return CONTENT_PREFIX + view_id + "/"


def view_target(origin: str, target: str, view_id: str) -> str:
    outer = urlsplit(origin)
    target_url = urlsplit(origin + target)
    query = [
        (key, value)
        for key, value in parse_qsl(target_url.query, keep_blank_values=True)
        if key != VIEW_PARAM
    ]
    query.append((VIEW_PARAM, view_id))
    return urlunsplit(
        (outer.scheme, outer.netloc, target_url.path, urlencode(query), target_url.fragment)
    )


def css_with_assets(css: str, prefix: str) -> str:
    """Переносит CSS-ссылки от корня в каталог ресурсов данного просмотра."""

    def replace(match: re.Match[str]) -> str:
        opening, quoted, value, import_prefix, import_quote, import_value = match.groups()
        if opening is not None:
            return f"{opening}{quoted}{prefix}{value[1:]}{quoted}"
        return f"{import_prefix}{import_quote}{prefix}{import_value[1:]}{import_quote}"

    return CSS_URL.sub(replace, css)


class SandboxDocument(HTMLParser):
    """Переносит ссылки на ресурсы, сохраняя doctype и авторские inline-скрипты."""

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

    def __init__(self, origin: str, view_id: str, route: str, file_path: str):
        super().__init__(convert_charrefs=False)
        self.origin, self.view_id, self.route = origin, view_id, route
        self.prefix = content_path(view_id)
        self.asset_base = self.prefix + file_path.rpartition("/")[0].removeprefix("/")
        if not self.asset_base.endswith("/"):
            self.asset_base += "/"
        self.output: list[str] = []
        self.have_head = False
        self.bootstrap_added = False
        self.in_style = False

    def bootstrap(self) -> None:
        if self.bootstrap_added:
            return
        self.bootstrap_added = True
        self.output.append(
            f'<base href="{escape(self.asset_base, quote=True)}">'
            f'<script crossorigin="use-credentials" src="{self.prefix}__notemora/runtime.js"></script>'
            f'<script type="module" crossorigin="use-credentials" src="{self.prefix}__notemora/widget.js"></script>'
        )

    def asset_url(self, value: str) -> str:
        if not value or value.startswith(("#", "data:", "blob:")):
            return value
        resolved = urljoin(self.origin + self.asset_base, value)
        parsed = urlsplit(resolved)
        if f"{parsed.scheme}://{parsed.netloc}" != self.origin:
            return value
        path = (
            parsed.path
            if parsed.path.startswith(self.prefix)
            else self.prefix + parsed.path.lstrip("/")
        )
        return urlunsplit(("", "", path, parsed.query, parsed.fragment))

    def start(self, tag: str, attrs: list[tuple[str, str | None]], end: str) -> None:
        if tag == "base":
            return
        if tag not in {"html", "head"} and not self.bootstrap_added:
            self.bootstrap()
        attributes = dict(attrs)
        names = RESOURCE_ATTRIBUTES.get(tag, set())
        if tag == "link" and not set((attributes.get("rel") or "").lower().split()) & RESOURCE_REL:
            names = set()
        for name in names:
            if attributes.get(name):
                attributes[name] = self.asset_url(attributes[name])
                if tag in {"img", "link", "script", "audio", "video"}:
                    attributes["crossorigin"] = "use-credentials"
        if tag in {"a", "area", "iframe"}:
            attr = "src" if tag == "iframe" else "href"
            value = attributes.get(attr)
            if value and not value.startswith("#"):
                destination = urlsplit(urljoin(self.origin + self.route, value))
                if f"{destination.scheme}://{destination.netloc}" == self.origin:
                    target = urlunsplit(
                        ("", "", destination.path, destination.query, destination.fragment)
                    )
                    attributes[attr] = view_target(self.origin, target, self.view_id)
        if attributes.get("style"):
            attributes["style"] = css_with_assets(attributes["style"], self.prefix)
        if "srcset" in attributes and "data:" not in (attributes["srcset"] or ""):
            entries = []
            for entry in (attributes["srcset"] or "").split(","):
                if parts := entry.strip().split(maxsplit=1):
                    entries.append(" ".join([self.asset_url(parts[0]), *parts[1:]]))
            attributes["srcset"] = ", ".join(entries)
            if tag == "img":
                attributes["crossorigin"] = "use-credentials"
        rendered = "".join(
            f' {name}="{escape(value, quote=True)}"' if value is not None else f" {name}"
            for name, value in attributes.items()
        )
        self.output.append(f"<{tag}{rendered}{end}")
        if tag == "head":
            self.bootstrap()
        if tag == "style":
            self.in_style = True

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.start(tag, attrs, ">")

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.start(tag, attrs, "/>")

    def handle_endtag(self, tag: str) -> None:
        if tag == "style":
            self.in_style = False
        if tag != "base":
            self.output.append(f"</{tag}>")

    def handle_data(self, data: str) -> None:
        self.output.append(css_with_assets(data, self.prefix) if self.in_style else data)

    def handle_decl(self, decl: str) -> None:
        self.output.append(f"<!{decl}>")

    def handle_comment(self, data: str) -> None:
        self.output.append(f"<!--{data}-->")

    def handle_entityref(self, name: str) -> None:
        self.output.append(f"&{name};")

    def handle_charref(self, name: str) -> None:
        self.output.append(f"&#{name};")

    def render(self, page: bytes) -> str:
        self.feed(page.decode("utf-8-sig").replace(LEGACY_WIDGET, ""))
        self.close()
        self.bootstrap()
        return "".join(self.output)
