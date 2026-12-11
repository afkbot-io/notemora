import type { ReviewContext } from "./contracts";

export const SITE_VIEW_PARAM = "__notemora_view";
export const SITE_THREAD_PARAM = "__notemora_thread";
export const siteThreadId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const privateParam =
  /token|secret|password|credential|session|signature|authorization|apikey|cookie|email|jwt|bearer|^(auth|code|accesscode|state|csrf|otp|nonce|sig|sid|key|pass|pin|username|assertion|login|hmac)$/i;

function routeQuery(query: string) {
  return query
    .split("&")
    .filter((part) => {
      const pair = new URLSearchParams(part).entries().next().value;
      if (!pair) return false;
      const [key, value] = pair;
      return (
        /^[a-z0-9_.\[\]-]{1,64}$/i.test(key) &&
        !key.toLowerCase().startsWith("__notemora_") &&
        !privateParam.test(key.replace(/[^a-z0-9]/gi, "")) &&
        !/^eyJ[a-z0-9_-]+\.[a-z0-9_-]+\.|rv_(session|pat|site|widget|view)_|[\x00-\x1f\x7f]|(?:^|[?&#])(token|password|secret|code)=/i.test(
          value,
        )
      );
    })
    .join("&");
}

/** Хранит относительный маршрут, исключая ключи авторизации и служебные параметры. */
export function sitePath(url: URL): string | undefined {
  const query = routeQuery(url.search.slice(1));
  const fragment = url.hash.slice(1);
  const split = fragment.indexOf("?");
  const anchor = split < 0 ? fragment : fragment.slice(0, split);
  const fragmentQuery = split < 0 ? "" : routeQuery(fragment.slice(split + 1));
  const hash = isRouteAnchor(anchor)
    ? "#" + anchor + (fragmentQuery ? "?" + fragmentQuery : "")
    : "";
  const path = url.pathname + (query ? "?" + query : "") + hash;
  return path.length <= 1800 ? path : undefined;
}

function isRouteAnchor(value: string) {
  try {
    return /^!?[\p{L}\p{N}_./~+-]+$/u.test(decodeURIComponent(value));
  } catch {
    return false;
  }
}

/** У старых обсуждений путь хранится отдельно от ключа страницы. */
export function savedSitePath(context: ReviewContext): string | undefined {
  if (context.surface !== "site") return;
  if (context.sitePath) return context.sitePath;
  if (!context.url) return;
  try {
    const url = new URL(context.url);
    if (!context.pageKey.startsWith(url.pathname)) return url.pathname;
    const extra = context.pageKey.slice(url.pathname.length);
    return /^[?#]/.test(extra) ? url.pathname + extra : url.pathname;
  } catch {
    return undefined;
  }
}

/** Старые SPA с явной ссылкой на скрытый раздел могут восстановить обычный hash. */
export function sectionPath(node: Element): string | undefined {
  const section = node.closest("[data-page],section[id]");
  const name = section?.getAttribute("data-page") || section?.id;
  if (!name || !/^[a-z0-9_-]+$/i.test(name)) return;
  const anchor = "#" + name;
  if (!document.querySelector(`a[href="${CSS.escape(anchor)}"]`)) return;
  const url = new URL(location.href);
  url.hash = anchor;
  return sitePath(url);
}
