export const SITE_VERSION_PARAM = "__notemora_version";

export const DIFF_PARAM = "__notemora_diff";

/** Сохраняет маршрут и открывает сравнение именно для версии обсуждения. */
export function previousLink(site: string, path: string, version: number) {
  if (!path.startsWith("/") || path.startsWith("//")) return "";
  const url = URL.parse(path, location.origin);
  if (!url || url.origin !== location.origin) return "";
  url.searchParams.set(SITE_VERSION_PARAM, String(version));
  url.searchParams.set(DIFF_PARAM, "previous");
  return "/sites/" + site + url.pathname + url.search + url.hash;
}

/** Открепляет номер версии от маршрута внутри опубликованной сборки. */
export function splitSiteTarget(target: string) {
  const url = new URL(target, location.origin);
  const previous = url.searchParams.get(DIFF_PARAM) === "previous";
  const raw = url.searchParams.get(SITE_VERSION_PARAM);
  const number = raw && /^[1-9][0-9]{0,9}$/.test(raw) ? Number(raw) : null;
  url.search = url.search
    .slice(1)
    .split("&")
    .filter((part) => {
      const key = new URLSearchParams(part).keys().next().value;
      return key !== SITE_VERSION_PARAM && key !== DIFF_PARAM;
    })
    .join("&");
  return {
    previous,
    target: url.pathname + url.search + url.hash,
    version: number && number <= 2147483647 ? number : null,
  };
}
