import { z } from "zod/mini";
import type { Thread } from "./api";
import { SITE_VERSION_PARAM } from "./site-version";
export function compareThreadActivity(a: Thread, b: Thread) {
  const first = a.comments.at(-1)?.createdAt ?? "";
  const second = b.comments.at(-1)?.createdAt ?? "";
  const fraction = (value: string) =>
    Number(value.match(/\.(\d{1,6})/)?.[1]?.padEnd(6, "0") ?? 0);
  return (
    (Date.parse(second) || 0) - (Date.parse(first) || 0) ||
    fraction(second) - fraction(first) ||
    b.id.localeCompare(a.id)
  );
}

/** Ссылка на сайт открывает сохранённый маршрут и привязанный комментарий. */
export function sourceLink(thread: Thread) {
  if (!thread.context.url) return "";
  const url = new URL(thread.context.url);
  if (thread.context.surface === "site" && thread.context.siteId) {
    const page = thread.context.pageKey;
    const extra = page.startsWith(url.pathname)
      ? page.slice(url.pathname.length)
      : "";
    const legacyRoute =
      /^\?id=[a-z0-9_-]{1,160}$/i.test(extra) &&
      url.pathname.endsWith("/iframe.html")
        ? extra
        : (extra.match(/^#!?\/[^?#]*$/)?.[0] ?? "");
    const path = thread.context.sitePath ?? url.pathname + legacyRoute;
    const target = new URL(path, location.origin);
    if (!path.startsWith("/") || target.origin !== location.origin) return "";
    if (thread.siteVersion)
      target.search +=
        (target.search ? "&" : "?") +
        SITE_VERSION_PARAM +
        "=" +
        thread.siteVersion;
    if (z.uuid().safeParse(thread.id).success)
      target.search +=
        (target.search ? "&" : "?") + "__notemora_thread=" + thread.id;
    return `/sites/${thread.context.siteId}${target.pathname}${target.search}${target.hash}`;
  }
  if (thread.context.surface === "storybook")
    url.searchParams.set("id", thread.context.pageKey);
  return url.href;
}
