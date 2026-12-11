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
  const rect = target && visibleRect(target);
  const context = {
    url: safePageUrl(location.href),
    viewport: { width, height },
    devicePixelRatio,
    scrollX,
    scrollY,
    capturedAt: new Date().toISOString(),
    targetVisible: Boolean(rect),
    method: "dom-render",
  };
  const { canvas, targetRect } = sandbox
    ? await (
        await import("./sandbox-capture")
      ).renderSandbox(
        width,
        height,
        context.scrollX,
        context.scrollY,
        context.devicePixelRatio,
        rect ? target : null,
      )
    : { canvas: await renderWithClone(width, height), targetRect: rect };
  context.targetVisible = Boolean(targetRect);
  let result = canvas;
  try {
    if (targetRect) result = focusCanvas(canvas, targetRect, width, height);
    let blob = await encode(result, "image/png");
    const uploadLimit = 5 * 1024 * 1024;
    if (blob.size > uploadLimit) {
      blob = await encode(result, "image/jpeg");
      if (blob.size > uploadLimit) throw new Error("Снимок превышает 5 МиБ");
    }
    return { blob, context };
  } finally {
    if (result !== canvas) result.width = 0;
    canvas.width = 0;
  }
}

type VisibleRect = NonNullable<ReturnType<typeof visibleRect>>;

function paddedRange(
  start: number,
  size: number,
  limit: number,
  minimum: number,
) {
  const length = Math.min(limit, Math.max(minimum, size + 48));
  const offset = Math.max(
    0,
    Math.min(limit - length, start + (size - length) / 2),
  );
  return { start: offset, length };
}

/** Увеличивает нужную область уже замаскированного снимка и рисует рамку. */
function focusCanvas(
  source: HTMLCanvasElement,
  rect: VisibleRect,
  width: number,
  height: number,
) {
  const regionX = paddedRange(rect.left, rect.width, width, 260);
  const regionY = paddedRange(rect.top, rect.height, height, 104);
  const sourceX = source.width / width;
  const sourceY = source.height / height;
  const cropWidth = regionX.length * sourceX;
  const cropHeight = regionY.length * sourceY;
  const scale = Math.min(1, 1280 / cropWidth, 960 / cropHeight);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(cropWidth * scale));
  canvas.height = Math.max(1, Math.round(cropHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Снимок элемента недоступен");
  context.drawImage(
    source,
    regionX.start * sourceX,
    regionY.start * sourceY,
    cropWidth,
    cropHeight,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  const x = canvas.width / regionX.length;
  const y = canvas.height / regionY.length;
  const left = Math.max(2, (rect.left - regionX.start) * x);
  const top = Math.max(2, (rect.top - regionY.start) * y);
  const right = Math.min(
    canvas.width - 2,
    (rect.left + rect.width - regionX.start) * x,
  );
  const bottom = Math.min(
    canvas.height - 2,
    (rect.top + rect.height - regionY.start) * y,
  );
  if (right > left && bottom > top) {
    context.strokeStyle = "#fff";
    context.lineWidth = 5;
    context.strokeRect(left, top, right - left, bottom - top);
    context.strokeStyle = "#315bdf";
    context.lineWidth = 3;
    context.strokeRect(left, top, right - left, bottom - top);
  }
  return canvas;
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
