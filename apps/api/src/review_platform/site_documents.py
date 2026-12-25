"""Подготавливает HTML и локальные ресурсы для документа с непрозрачным origin."""

import re
from base64 import b64encode
from collections.abc import Callable
from html import escape
from html.parser import HTMLParser
from pathlib import PurePosixPath
from urllib.parse import quote, unquote, unquote_plus, urljoin, urlsplit, urlunsplit

VIEW_PARAM = "__notemora_view"
THREAD_PARAM = "__notemora_thread"
CONTENT_PREFIX = "/__notemora/content/"
LEGACY_WIDGET = '<script type="module" src="/__notemora/widget.js"></script>'
CSS_STRING = r"""(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')"""
CSS_REFERENCE = re.compile(
    rf"""(?P<url>(?<![\w-])url\(\s*)(?P<value>{CSS_STRING}|(?:\\[\s\S]|[^\s"'()\\])+)\s*\)"""
    rf"""|(?P<import>@import\s+)(?P<import_value>{CSS_STRING})"""
    rf"""|/\*[\s\S]*?\*/|{CSS_STRING}""",
    re.I,
)
FONT_TYPES = {
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".eot": "application/vnd.ms-fontobject",
}
MAX_INLINE_FONT_DATA = 32 * 1024 * 1024
SRCSET_URL = re.compile(r"[^,\s]\S*")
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
        part
        for part in target_url.query.split("&")
        if part and unquote_plus(part.partition("=")[0]) != VIEW_PARAM
    ]
    query.append(f"{VIEW_PARAM}={view_id}")
    return urlunsplit(
        (outer.scheme, outer.netloc, target_url.path, "&".join(query), target_url.fragment)
    )


_PRIVATE_PARAM = re.compile(
    r"token|secret|password|credential|session|signature|authorization|apikey|cookie|email|jwt|bearer|"
    r"^(auth|code|accesscode|state|csrf|otp|nonce|sig|sid|key|pass|pin|username|assertion|login|hmac)$",
    re.I,
)


def _route_query(query: str) -> str:
    parts = []
    for part in query.split("&"):
        key, _, value = part.partition("=")
        key, value = unquote_plus(key), unquote_plus(value)
        if (
            re.fullmatch(r"[a-z0-9_.\[\]-]{1,64}", key, re.I)
            and not key.lower().startswith("__notemora_")
            and not _PRIVATE_PARAM.search(re.sub(r"[^a-z0-9]", "", key, flags=re.I))
            and not re.search(
                r"^eyJ[a-z0-9_-]+\.[a-z0-9_-]+\.|rv_(session|pat|site|widget|view)_|"
                r"[\x00-\x1f\x7f]|(?:^|[?&#])(token|password|secret|code)=",
                value,
                re.I,
            )
        ):
            parts.append(part)
    return "&".join(parts)


def stored_site_path(value: str) -> str | None:
    """Проверяет относительную ссылку и отбрасывает секретные параметры."""
    if not value.startswith("/") or value.startswith("//") or re.search(r"[\x00-\x20\x7f]", value):
        return None
    parts = urlsplit(value)
    decoded_path = unquote(parts.path)
    if (
        decoded_path.startswith("//")
        or "\\" in decoded_path
        or re.search(r"[\x00-\x1f\x7f]", decoded_path)
        or any(
            part.lower() in {".", "..", "sites", "__notemora"} for part in decoded_path.split("/")
        )
    ):
        return None
    anchor, _, fragment_query = parts.fragment.partition("?")
    fragment = ""
    if re.fullmatch(r"!?[\w./~+-]+", unquote(anchor)):
        clean_query = _route_query(fragment_query)
        fragment = anchor + (f"?{clean_query}" if clean_query else "")
    return urlunsplit(("", "", parts.path, _route_query(parts.query), fragment))


class SandboxStyles:
    """Переносит локальные ссылки и встраивает шрифты из той же публикации."""

    def __init__(self, origin: str, prefix: str, read_font: Callable[[str], bytes | None]):
        self.origin = origin
        self.prefix = prefix
        self.read_font = read_font
        self.fonts: dict[str, str] = {}
        self.remaining = MAX_INLINE_FONT_DATA

    def font_url(self, value: str, base: str) -> str | None:
        try:
            url = urlsplit(urljoin(base, value))
        except ValueError:
            return None
        if f"{url.scheme}://{url.netloc}" != self.origin:
            return None
        path = unquote(url.path.removeprefix(self.prefix).lstrip("/"))
        media_type = FONT_TYPES.get(PurePosixPath(path).suffix.lower())
        if not media_type:
            return None
        if path not in self.fonts:
            content = self.read_font(path)
            self.fonts[path] = (
                f"data:{media_type};base64,{b64encode(content).decode()}" if content else ""
            )
        data = self.fonts[path]
        if not data or len(data) > self.remaining:
            return None
        self.remaining -= len(data)
        return data

    def rewrite(self, css: str, file_path: str) -> str:
        base = self.origin + "/" + quote(file_path, safe="/")

        def replace(match: re.Match[str]) -> str:
            opening = match.group("url") or match.group("import")
            if opening is None:
                return match[0]
            token = match.group("value") or match.group("import_value")
            delimiter = token[0] if token[0] in ('"', "'") else ""
            value = token[1:-1] if delimiter else token
            if match.group("url") and (font := self.font_url(value, base)):
                return f'url("{font}")'
            if value.startswith("/") and not value.startswith(("//", self.prefix)):
                suffix = ")" if match.group("url") else ""
                return f"{opening}{delimiter}{self.prefix}{value[1:]}{delimiter}{suffix}"
            return match[0]

        return CSS_REFERENCE.sub(replace, css)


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

    def __init__(
        self, origin: str, view_id: str, route: str, file_path: str, styles: SandboxStyles
    ):
        super().__init__(convert_charrefs=False)
        self.origin, self.view_id, self.route = origin, view_id, route
        self.file_path, self.styles = file_path, styles
        self.prefix = content_path(view_id)
        self.asset_base = self.prefix + file_path.rpartition("/")[0].removeprefix("/")
        if not self.asset_base.endswith("/"):
            self.asset_base += "/"
        self.output: list[str] = []
        self.widget = True
        self.bootstrap_added = False
        self.in_style = False

    def bootstrap(self) -> None:
        if self.bootstrap_added:
            return
        self.bootstrap_added = True
        self.output.append(
            f'<base href="{escape(self.asset_base, quote=True)}">'
            f'<script crossorigin="use-credentials" src="{self.prefix}__notemora/runtime.js"></script>'
            + (
                f'<script type="module" crossorigin="use-credentials" src="{self.prefix}__notemora/widget.js"></script>'
                if self.widget
                else ""
            )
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

    def rewrite_resources(self, tag: str, attributes: dict[str, str | None]) -> None:
        """Направляет ресурсы страницы в текущую сессию просмотра."""
        names = RESOURCE_ATTRIBUTES.get(tag, set())
        if tag == "link" and not set((attributes.get("rel") or "").lower().split()) & RESOURCE_REL:
            names = set()
        for name in names:
            if attributes.get(name):
                attributes[name] = self.asset_url(attributes[name])
                if tag in {"img", "link", "script", "audio", "video"}:
                    attributes["crossorigin"] = "use-credentials"
        if tag in {"img", "source"} and (srcset := attributes.get("srcset")):
            attributes["srcset"] = self.rewrite_srcset(srcset)
            if tag == "img":
                attributes["crossorigin"] = "use-credentials"

    def rewrite_srcset(self, value: str) -> str:
        """Запятые внутри URL допустимы, включая встроенные изображения и параметры."""
        entries = []
        cursor = 0
        while match := SRCSET_URL.search(value, cursor):
            url = match.group()
            cursor = match.end()
            descriptor = ""
            if not url.endswith(","):
                comma = value.find(",", cursor)
                end = len(value) if comma == -1 else comma
                descriptor = value[cursor:end].strip()
                cursor = end + 1
            resource = self.asset_url(url.rstrip(","))
            entries.append(f"{resource} {descriptor}" if descriptor else resource)
        return ", ".join(entries)

    def rewrite_navigation(self, tag: str, attributes: dict[str, str | None]) -> None:
        """Сохраняет текущий просмотр при переходах внутри сайта."""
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

    def start(self, tag: str, attrs: list[tuple[str, str | None]], end: str) -> None:
        if tag == "base":
            return
        if tag not in {"html", "head"} and not self.bootstrap_added:
            self.bootstrap()
        attributes = dict(attrs)
        self.rewrite_resources(tag, attributes)
        self.rewrite_navigation(tag, attributes)
        if attributes.get("style"):
            attributes["style"] = self.styles.rewrite(attributes["style"], self.file_path)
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
        self.output.append(self.styles.rewrite(data, self.file_path) if self.in_style else data)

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
