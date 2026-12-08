import { toSvg } from "html-to-image";

const privateElements =
  "input, textarea, select, [contenteditable], [data-review-private], [data-review-widget]";

function includeInSnapshot(node: HTMLElement): boolean {
  if (!(node instanceof Element)) return true;
  if (
    node.matches(
      `${privateElements}, head, script, style, link, template, iframe, object, embed, video, canvas`,
    )
  )
    return false;

  // SVG клонируется целиком. Исключаем приватные узлы и ссылки на внешние определения.
  return (
    node.localName !== "svg" ||
    !node.querySelector(`${privateElements}, use, foreignObject`)
  );
}

async function drawViewport(
  root: HTMLElement,
  width: number,
  height: number,
  x: number,
  y: number,
  pixelRatio: number,
  signal: AbortSignal,
): Promise<HTMLCanvasElement> {
  const snapshot = await toSvg(root, {
    width,
    height,
    style: {
      overflow: "visible",
      height: `${Math.max(height, root.scrollHeight)}px`,
    },
    filter: includeInSnapshot,
    skipFonts: true,
    includeQueryParams: true,
    fetchRequestInit: { credentials: "omit", signal },
  });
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

  const image = new Image();
  image.src =
    "data:image/svg+xml;charset=utf-8," +
    encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await image.decode();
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
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Рендерит viewport внутри документа sandbox без создания дочернего iframe. */
export async function renderSandbox(
  width: number,
  height: number,
  x: number,
  y: number,
  pixelRatio: number,
): Promise<HTMLCanvasElement> {
  const root = document.documentElement;
  if (!includeInSnapshot(root)) throw new Error("Снимок страницы отключён");
  const deadline = AbortSignal.timeout(6000);
  const timeout = new Promise<never>((_, reject) => {
    deadline.addEventListener("abort", () => reject(deadline.reason), {
      once: true,
    });
  });
  return Promise.race([
    drawViewport(root, width, height, x, y, pixelRatio, deadline),
    timeout,
  ]);
}
