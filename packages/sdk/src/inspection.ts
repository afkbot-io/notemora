import { anchorFor, locate } from "./anchors";

const excluded =
  "input, textarea, select, option, [contenteditable], [data-review-widget], [data-review-private], script, style, template, iframe, object, embed, video, [hidden]";
export const tags: Record<string, string> = {
  button: "Кнопка",
  a: "Ссылка",
  img: "Изображение",
  canvas: "Рисунок",
  p: "Текст",
  h1: "Заголовок",
  h2: "Заголовок",
  h3: "Заголовок",
  h4: "Заголовок",
  h5: "Заголовок",
  h6: "Заголовок",
  html: "Страница",
  li: "Пункт списка",
};

/** Передаём геометрию и оформление, без значений полей и текста страницы. */
export function inspectElements(scale = 1) {
  const blocks = [];
  const nodes = document.body.querySelectorAll("*");
  for (
    let i = 0;
    i < Math.min(nodes.length, 5000) && blocks.length < 600;
    i++
  ) {
    const node = nodes[i]!;
    if (!(node instanceof HTMLElement) || node.closest(excluded)) continue;
    if (
      !tags[node.localName] &&
      !node.hasAttribute("data-review-id") &&
      node.childElementCount > 0 &&
      !Array.from(node.childNodes).some(
        (child) => child.nodeType === Node.TEXT_NODE,
      )
    )
      continue;
    const box = node.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) continue;
    const style = getComputedStyle(node);
    if (style.visibility !== "visible" || style.opacity === "0") continue;
    const anchor = anchorFor(
      node,
      box.left + box.width / 2,
      box.top + box.height / 2,
    );
    if (!anchor) continue;
    const kind = tags[node.localName] ?? "Блок";
    blocks.push({
      anchor: {
        ...anchor,
        label: node.getAttribute("data-review-label")?.slice(0, 160) || kind,
      },
      kind,
      key: anchor.key,
      left: Math.round((box.left + scrollX) * scale),
      top: Math.round((box.top + scrollY) * scale),
      width: Math.round(box.width * scale),
      height: Math.round(box.height * scale),
      size: parseFloat(style.fontSize),
      weight: parseInt(style.fontWeight),
      color: style.color,
      background: style.backgroundColor,
      padding: style.padding,
      margin: style.margin,
      radius: style.borderRadius,
      align: style.textAlign,
    });
  }
  return blocks;
}

/** Принимает только команду выбора от кабинета. Отправка всегда остаётся за человеком. */
export function listenForDiscussion(
  origin: string,
  signal: AbortSignal,
  choose: (node: Element | null, summary: string) => void,
  ui: HTMLElement,
  dismiss: () => void,
) {
  let id = "";
  const report = () => {
    if (!id) return;
    const rect = ui.querySelector(".panel")?.getBoundingClientRect();
    parent.postMessage(
      { type: "notemora:panel", id, rect: rect?.toJSON() },
      origin,
    );
    if (!rect) id = "";
  };
  const observer = new MutationObserver(report);
  observer.observe(ui, { childList: true });
  signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  window.addEventListener("resize", report, { signal });
  window.addEventListener(
    "message",
    (event) => {
      const data = event.data;
      if (
        event.origin !== origin ||
        event.source !== parent ||
        typeof data?.id !== "string" ||
        data.id.length > 64
      )
        return;
      if (data.type === "notemora:dismiss" && id && data.id === id) {
        id = "";
        dismiss();
        return;
      }
      if (data?.type !== "notemora:discuss" || typeof data.summary !== "string")
        return;
      id = data.id;
      const block = inspectElements().find((item) => item.key === data.key);
      const node = block ? locate(block.anchor) : null;
      if (node) node.scrollIntoView({ block: "center", behavior: "instant" });
      choose(node, data.summary.slice(0, 300));
      report();
    },
    { signal },
  );
}
