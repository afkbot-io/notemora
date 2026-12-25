import { listenForComparison } from "./comparison";
import { element } from "./widget-elements";
import styles from "./widget.css?inline";

/** Отсекает пути и учётные данные до подключения виджета к странице. */
export function serviceOrigin(serviceUrl: string) {
  const service = new URL(serviceUrl);
  if (
    service.pathname !== "/" ||
    service.search ||
    service.hash ||
    service.username ||
    service.password ||
    (service.protocol !== "https:" &&
      !(
        service.protocol === "http:" &&
        (["127.0.0.1", "localhost", "[::1]"].includes(service.hostname) ||
          service.hostname.endsWith(".localhost"))
      ))
  )
    throw new Error("Укажите HTTPS origin Notemora либо локальный loopback");
  return service.origin;
}

/** Создаёт изолированное дерево и подписки, живущие до отмены сигнала. */
export function createWidgetHost(
  origin: string,
  embedded: boolean,
  screenshots: boolean,
  signal: AbortSignal,
) {
  if (embedded && screenshots && parent !== window)
    listenForComparison(origin, signal);
  const host = element("div");
  host.setAttribute("data-review-widget", "");
  if (embedded && parent !== window) {
    window.addEventListener(
      "message",
      (event) => {
        if (
          event.origin !== origin ||
          event.source !== parent ||
          event.data?.type !== "notemora:theme"
        )
          return;
        host.dataset.theme = event.data.theme === "dark" ? "dark" : "light";
      },
      { signal },
    );
  }
  host.style.cssText =
    "position:fixed;inset:0;pointer-events:none;z-index:2147483600;";
  const shadow = host.attachShadow({ mode: "open" });
  const sheet = element("style", styles);
  const ui = element("div");
  const geometry = element("div", "", "geometry");
  shadow.append(sheet, geometry, ui);

  return { host, shadow, ui, geometry };
}
