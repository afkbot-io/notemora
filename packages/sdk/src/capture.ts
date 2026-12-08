import type { ReviewAnchor } from "./contracts";
import { locate, safePageUrl, visibleRect } from "./anchors";

export interface Capture {
  blob: Blob;
  context: Record<string, unknown>;
}

/** DOM-снимок текущего viewport. Маскирует поля/приватные узлы до рендера и исключает виджет. */
export async function capture(
  anchor: ReviewAnchor,
  onCurrentPage = true,
  sandbox = false,
): Promise<Capture> {
  const width = Math.min(innerWidth, 4096),
    height = Math.min(innerHeight, 4096);
  const target = onCurrentPage ? locate(anchor) : null;
  const context = {
    url: safePageUrl(location.href),
    viewport: { width, height },
    devicePixelRatio,
    scrollX,
    scrollY,
    capturedAt: new Date().toISOString(),
    targetVisible: target !== null && visibleRect(target) !== null,
    method: "dom-render",
  };
  const canvas = sandbox
    ? await (
        await import("./sandbox-capture")
      ).renderSandbox(
        width,
        height,
        context.scrollX,
        context.scrollY,
        context.devicePixelRatio,
      )
    : await renderWithClone(width, height);
  try {
    let blob = await encode(canvas, "image/png");
    const uploadLimit = 5 * 1024 * 1024;
    if (sandbox && blob.size > uploadLimit) {
      blob = await encode(canvas, "image/jpeg");
      if (blob.size > uploadLimit) throw new Error("Снимок превышает 5 МиБ");
    }
    return { blob, context };
  } finally {
    canvas.width = 0;
  }
}

async function renderWithClone(width: number, height: number) {
  const { default: html2canvas } = await import("html2canvas");
  return html2canvas(document.documentElement, {
    x: scrollX,
    y: scrollY,
    width,
    height,
    scale: Math.min(2, devicePixelRatio),
    useCORS: true,
    allowTaint: false,
    logging: false,
    imageTimeout: 4000,
    removeContainer: true,
    ignoreElements: (node) => node.hasAttribute("data-review-widget"),
    onclone: (document) => {
      for (const node of document.querySelectorAll(
        'input,textarea,select,[contenteditable="true"],[data-review-private]',
      )) {
        const rect = node.getBoundingClientRect();
        const placeholder = document.createElement("div");
        placeholder.textContent = "Скрыто";
        const computed = document.defaultView?.getComputedStyle(node);
        placeholder.style.cssText = `box-sizing:border-box;width:${rect.width}px;height:${rect.height}px;background:#dbe2ee;color:transparent;display:${computed?.display ?? "block"};margin:${computed?.margin ?? "0"};vertical-align:${computed?.verticalAlign ?? "baseline"};`;
        node.replaceWith(placeholder);
      }
    },
  });
}

function encode(canvas: HTMLCanvasElement, type: "image/png" | "image/jpeg") {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (value) =>
        value ? resolve(value) : reject(new Error("Снимок не получен")),
      type,
      0.82,
    ),
  );
}
