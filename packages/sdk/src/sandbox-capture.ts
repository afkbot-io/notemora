import { toSvg } from "html-to-image";

const privateElements =
  "input, textarea, select, [contenteditable], [data-review-private], [data-review-widget]";

type CaptureMode = "comment" | "comparison";

function includeInSnapshot(node: HTMLElement, mode: CaptureMode): boolean {
  if (!(node instanceof Element)) return true;
  if (
    node.matches(
      `${privateElements}, head, script, style, link, template, iframe, object, embed, video`,
    )
  )
    return false;

  if (node instanceof HTMLCanvasElement) {
    if (
      mode !== "comparison" ||
      !node.width ||
      !node.height ||
      !node.getClientRects().length
    )
      return false;
    if (node.width * node.height > 16_000_000)
      throw new Error("Слишком большой холст для сравнения");
    return true;
  }

  // SVG клонируется целиком. Исключаем приватные узлы и ссылки на внешние определения.
  return (
    node.localName !== "svg" ||
    !node.querySelector(`${privateElements}, use, foreignObject`)
  );
}

type Rect = { left: number; top: number; width: number; height: number };
type SandboxCapture = { canvas: HTMLCanvasElement; targetRect: Rect | null };

async function decodeSvg(markup: string) {
  const image = new Image();
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(markup);
  await image.decode();
  return image;
}

function targetMask(content: Element, marker: string): boolean {
  const target = content.querySelector<HTMLElement | SVGElement>(`[${marker}]`);
  if (!target?.style) return false;
  // Прячем пиксели, сохраняя раскладку клона, включая отступы и прокрутку.
  for (const node of content.querySelectorAll<HTMLElement | SVGElement>("*")) {
    if (node.style && node.style.visibility !== "collapse")
      node.style.setProperty("visibility", "hidden", "important");
  }
  target.style.setProperty("visibility", "visible", "important");
  target.style.setProperty("color", "transparent", "important");
  target.style.setProperty("background", "transparent", "important");
  target.style.setProperty("text-shadow", "none", "important");
  target.style.setProperty("box-shadow", "none", "important");
  target.style.setProperty("outline", "2px solid #ff00ff", "important");
  target.style.setProperty("outline-offset", "-1px", "important");
  return true;
}

function measureTarget(
  image: HTMLImageElement,
  width: number,
  height: number,
): Rect | null {
  const mask = document.createElement("canvas");
  mask.width = width;
  mask.height = height;
  const context = mask.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  try {
    context.drawImage(image, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height).data;
    let left = width,
      top = height,
      right = -1,
      bottom = -1;
    for (let i = 0; i < pixels.length; i += 4) {
      if (
        (pixels[i] ?? 0) < 220 ||
        (pixels[i + 1] ?? 255) > 35 ||
        (pixels[i + 2] ?? 0) < 220 ||
        !pixels[i + 3]
      )
        continue;
      const x = (i / 4) % width;
      const y = Math.floor(i / 4 / width);
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
    return right >= left && bottom >= top
      ? { left, top, width: right + 1 - left, height: bottom + 1 - top }
      : null;
  } finally {
    mask.width = 0;
  }
}

/** WebKit декодирует вложенные PNG после первого рисования SVG.
 * Проверяем уменьшенную копию, не читая миллионы пикселей каждый кадр. */
function drawImageFrame(
  image: HTMLImageElement,
  destination: CanvasRenderingContext2D,
) {
  const { canvas } = destination;
  destination.fillStyle = "#fff";
  destination.fillRect(0, 0, canvas.width, canvas.height);
  destination.drawImage(image, 0, 0, canvas.width, canvas.height);
}

/** Сравниваем миниатюры после отрисовки в итоговом масштабе. */
async function waitForImages(
  image: HTMLImageElement,
  destination: CanvasRenderingContext2D,
  signal: AbortSignal,
) {
  const sample = document.createElement("canvas");
  sample.width = 96;
  sample.height = 192;
  const ctx = sample.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Снимок страницы недоступен");
  let previous: Uint8ClampedArray | undefined;
  let stable = 0;
  for (let frame = 0; frame < 16; frame++) {
    signal.throwIfAborted();
    const { canvas } = destination;
    drawImageFrame(image, destination);
    ctx.drawImage(canvas, 0, 0, sample.width, sample.height);
    const pixels = ctx.getImageData(0, 0, sample.width, sample.height).data;
    const last = previous;
    stable =
      last && pixels.every((value, i) => value === last[i]) ? stable + 1 : 0;
    if (stable >= 3) return;
    previous = pixels;
    await new Promise<void>((resolve) => setTimeout(resolve, 24));
  }
  throw new Error("Снимок страницы ещё меняется");
}

async function drawViewport(
  root: HTMLElement,
  width: number,
  height: number,
  x: number,
  y: number,
  pixelRatio: number,
  target: Element | null,
  signal: AbortSignal,
  mode: CaptureMode,
): Promise<SandboxCapture> {
  const marker = `data-review-capture-${crypto.randomUUID()}`;
  target?.setAttribute(marker, "");
  let snapshot: string;
  try {
    snapshot = await toSvg(root, {
      width,
      height,
      style: {
        overflow: "visible",
        // Сохраняем раскладку узкого экрана, включая выступающие за него элементы.
        width: `${Math.min(width, innerWidth)}px`,
        height: `${Math.max(height, root.scrollHeight)}px`,
      },
      filter: (node) => includeInSnapshot(node, mode),
      skipFonts: true,
      includeQueryParams: true,
      fetchRequestInit: { credentials: "omit", signal },
    });
  } finally {
    target?.removeAttribute(marker);
  }
  signal.throwIfAborted();

  const svg = new DOMParser().parseFromString(
    decodeURIComponent(snapshot.slice(snapshot.indexOf(",") + 1)),
    "image/svg+xml",
  ).documentElement;
  const content = svg.firstElementChild;
  if (content?.localName !== "foreignObject")
    throw new Error("Снимок страницы недоступен");
  // WebKit не сдвигает содержимое foreignObject при смещении viewBox.
  const body = content.querySelector("body");
  if (body && (x !== 0 || y !== 0)) {
    const transform = body.style.transform;
    const original = transform && transform !== "none" ? ` ${transform}` : "";
    body.style.transform = `translate(${-x}px, ${-y}px)${original}`;
  }
  content.setAttribute("width", String(Math.max(width, x + width)));
  content.setAttribute("height", String(Math.max(height, y + height)));

  const serializer = new XMLSerializer();
  const base = decodeSvg(serializer.serializeToString(svg));
  const mask =
    target && targetMask(content, marker)
      ? decodeSvg(serializer.serializeToString(svg)).catch(() => undefined)
      : undefined;
  const [image, outline] = await Promise.all([base, mask]);
  signal.throwIfAborted();

  const scale = Math.min(
    2,
    pixelRatio,
    Math.sqrt(4_000_000 / (width * height)),
  );
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("Снимок страницы недоступен");
  if (mode === "comparison" && content.querySelector('img[src^="data:"]')) {
    await waitForImages(image, context, signal);
  } else {
    drawImageFrame(image, context);
  }
  const maskWidth = Math.min(width, canvas.width);
  const maskHeight = Math.min(height, canvas.height);
  const rect = outline && measureTarget(outline, maskWidth, maskHeight);
  return {
    canvas,
    targetRect: rect
      ? {
          left: (rect.left * width) / maskWidth,
          top: (rect.top * height) / maskHeight,
          width: (rect.width * width) / maskWidth,
          height: (rect.height * height) / maskHeight,
        }
      : null,
  };
}

/** Рендерит viewport внутри документа sandbox без создания дочернего iframe. */
export async function renderSandbox(
  width: number,
  height: number,
  x: number,
  y: number,
  pixelRatio: number,
  target: Element | null,
  mode: CaptureMode = "comment",
  parentSignal?: AbortSignal,
): Promise<SandboxCapture> {
  const root = document.documentElement;
  if (!includeInSnapshot(root, mode))
    throw new Error("Снимок страницы отключён");
  const controller = new AbortController();
  const deadline = controller.signal;
  const cancel = () => controller.abort();
  parentSignal?.throwIfAborted();
  parentSignal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 6000);
  const timeout = new Promise<never>((_, reject) => {
    deadline.addEventListener("abort", () => reject(deadline.reason), {
      once: true,
    });
  });
  try {
    return await Promise.race([
      drawViewport(
        root,
        width,
        height,
        x,
        y,
        pixelRatio,
        target,
        deadline,
        mode,
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener("abort", cancel);
  }
}
