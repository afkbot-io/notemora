export const SITE_VERSION_PARAM = "__notemora_version";

/** Открепляет номер версии от маршрута внутри опубликованной сборки. */
export function splitSiteTarget(target: string) {
  const url = new URL(target, location.origin);
  const raw = url.searchParams.get(SITE_VERSION_PARAM);
  const number = raw && /^[1-9][0-9]{0,9}$/.test(raw) ? Number(raw) : null;
  url.search = url.search
    .slice(1)
    .split("&")
    .filter((part) => {
      const key = new URLSearchParams(part).keys().next().value;
      return key !== SITE_VERSION_PARAM;
    })
    .join("&");
  return {
    target: url.pathname + url.search + url.hash,
    version: number && number <= 2147483647 ? number : null,
  };
}
