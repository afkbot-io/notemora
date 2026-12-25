"""Служебные скрипты просмотра сайта и загрузчик SDK."""

import json
from pathlib import PurePosixPath

from fastapi import HTTPException, Response
from starlette.responses import FileResponse

from .config import Settings
from .site_documents import THREAD_PARAM, VIEW_PARAM, content_path
from .site_versions import sdk_source


def runtime_response(
    settings: Settings, project_id: str, version: int, view_id: str, path: str, widget: bool
) -> Response:
    """Маршрутизация доступна всем режимам, виджет только авторизованному просмотру."""
    prefix = content_path(view_id)
    if path == "__notemora/runtime.js":
        code = RUNTIME.replace(
            "__CONFIG_OBJECT__",
            json.dumps(
                {
                    "cabinet": settings.web_origin,
                    "prefix": prefix,
                    "param": VIEW_PARAM,
                    "threadParam": THREAD_PARAM,
                    "viewId": view_id,
                }
            ),
        )
        return Response(code, media_type="text/javascript")
    if not widget:
        raise HTTPException(404, "Файл недоступен")
    if path == "__notemora/widget.js":
        options = {
            "serviceUrl": settings.web_origin,
            "projectId": project_id,
            "surface": "site",
            "build": f"v{version}",
            "siteSessionPath": prefix + "__notemora/widget",
        }
        return Response(
            f'import {{ initReview }} from "{prefix}__notemora/sdk/review.js";\n'
            f"const widget = initReview({json.dumps(options)});\n"
            'window.addEventListener("notemora:route", () => widget.refreshContext());',
            media_type="text/javascript",
        )
    if path.startswith("__notemora/sdk/"):
        name = path.removeprefix("__notemora/sdk/")
        if name.endswith(".js") and name == PurePosixPath(name).name and "\\" not in name:
            source = sdk_source(settings, name)
            if source.is_file():
                return FileResponse(source, media_type="text/javascript")
    raise HTTPException(404, "Файл недоступен")


RUNTIME = r"""(() => {
  const { cabinet, prefix, param, threadParam, viewId } = __CONFIG_OBJECT__;
  const fetchNative = window.fetch.bind(window);
  const current = () => new URL(location.href);
  const withView = url => { url.searchParams.set(param, viewId); return url.href; };
  const notify = () => {
    const url = current();
    url.search = url.search.slice(1).split("&").filter(part => {
      const key = new URLSearchParams(part).keys().next().value;
      return key !== param && key !== threadParam;
    }).join("&");
    if (parent !== window) parent.postMessage({type: "notemora:site-route", path: url.pathname + url.search + url.hash}, cabinet);
    dispatchEvent(new Event("notemora:route"));
  };
  const getAsset = (value) => {
    const url = new URL(value, document.baseURI);
    if (url.origin !== cabinet || url.pathname.startsWith(prefix)) return url.href;
    return cabinet + prefix + url.pathname.slice(1) + url.search + url.hash;
  };
  for (const [type, field] of [[HTMLLinkElement, "href"], [HTMLImageElement,"src"], [HTMLScriptElement,"src"]]) {
    const property = Object.getOwnPropertyDescriptor(type.prototype, field);
    Object.defineProperty(type.prototype, field, {...property, set(value) {
      const asset = getAsset(value);
      if (asset.startsWith(cabinet + prefix)) this.crossOrigin = "use-credentials";
      property.set.call(this, asset);
    }});
  }
  window.fetch = (input, init) => {
    const supplied = input instanceof Request ? input.url : input;
    const url = new URL(supplied, document.baseURI);
    if (url.origin !== cabinet || url.pathname.startsWith("/api/")) return fetchNative(input, init);
    const asset = getAsset(url.href);
    return fetchNative(input instanceof Request ? new Request(asset, input) : asset, {...init, credentials: "include"});
  };
  for (const name of ["pushState", "replaceState"]) {
    const original = history[name].bind(history);
    history[name] = (state, title, target) => {
      if (target === undefined || target === null) return original(state, title, target);
      const url = new URL(target, current());
      if (url.origin !== cabinet) return original(state, title, target);
      let href = withView(url);
      try { original(state, title, href); }
      catch (error) {
        if (error.name !== "SecurityError") throw error;
        if (href !== location.href) location[name === "replaceState" ? "replace" : "assign"](href);
        return;
      }
      notify();
    };
  }
  document.addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!link || link.target || link.hasAttribute("download")) return;
    const raw = link.getAttribute("href");
    if (!raw) return;
    const url = new URL(raw, current());
    if (url.origin !== cabinet || url.pathname.startsWith(prefix)) return;
    event.preventDefault();
    location.assign(withView(url));
  });
  addEventListener("popstate", notify);
  addEventListener("hashchange", notify);
  document.addEventListener("DOMContentLoaded", notify, {once: true});
})();"""
