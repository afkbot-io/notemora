import { validBlocks, type Block } from "./change-summary.ts";
import { alignment } from "./row-alignment.ts";
type Size = { width: number; height: number };
const budget = 4_000_000;

/** Рассчитывает размеры обеих растровых копий до передачи пикселей. */
function startCapture(id: string, frames: Window[], sizes: Map<Window, Size>) {
  const [a, b] = sizes.values();
  if (!a || !b) return;
  const width = Math.max(a.width, b.width);
  const max = Math.max(a.height, b.height);
  if (max > 32767 || width > 16384) {
    throw new Error("Размеры страниц не подходят для сравнения.");
  }
  const scale = Math.min(
    1,
    Math.sqrt(budget / (width * max)),
    8192 / max,
    8192 / width,
  );
  for (const target of frames) {
    const size = sizes.get(target)!;
    sizes.set(target, {
      width: Math.floor(width * scale),
      height: Math.floor(size.height * scale),
    });
    target.postMessage(
      {
        type: "notemora:compare",
        id,
        scale,
        measuredHeight: size.height,
        measuredWidth: size.width,
        captureWidth: width,
        captureHeight: max,
      },
      "*",
    );
  }
}
function matchesSize(image: unknown, size: Size): image is ImageData {
  return (
    image instanceof ImageData &&
    image.width === size.width &&
    image.height === size.height &&
    image.width * image.height <= budget
  );
}
function validDimension(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** Принимает сообщения только от изолированных окон текущего сравнения. */
function sender(event: MessageEvent, id: string, frames: Window[]) {
  if (frames.length !== 2 || event.origin !== "null" || event.data?.id !== id)
    return;
  return frames.find((frame) => event.source === frame);
}

/** Оба документа получают общий масштаб, даже если у них разная высота. */
export function snapshots(signal: AbortSignal) {
  return new Promise<[ImageData, ImageData, Block[], Block[]]>(
    (resolve, reject) => {
      let id = crypto.randomUUID();
      let retried = false;
      const sizes = new Map<Window, Size>();
      const blocks = new Map<Window, Block[]>();
      const pixels = new Map<Window, ImageData>();
      let frames: Window[] = [];
      const measure = () => {
        if (sizes.size === 2) return;
        if (frames.length !== 2)
          frames = Array.from(
            document.querySelectorAll<HTMLIFrameElement>(".comparing iframe"),
          ).flatMap((frame) =>
            frame.contentWindow ? [frame.contentWindow] : [],
          );
        if (frames.length !== 2) return;
        for (const frame of frames)
          frame.postMessage({ type: "notemora:measure", id }, "*");
      };
      let timer = setInterval(measure, 200);
      function cancel() {
        clearInterval(timer);
        for (const frame of frames)
          if (sizes.size === 2 && !pixels.has(frame))
            frame.postMessage({ type: "notemora:cancel", id }, "*");
        pixels.clear();
        blocks.clear();
        sizes.clear();
      }
      const deadline = setTimeout(
        () => reject(new Error("Страницы не ответили. Обновите снимки.")),
        13000,
      );
      signal.addEventListener(
        "abort",
        () => {
          cancel();
          clearTimeout(deadline);
          reject(signal.reason);
        },
        { once: true },
      );
      window.addEventListener(
        "message",
        (event) => {
          const frame = sender(event, id, frames);
          if (!frame) return;
          const { type, width, height, pixels: image } = event.data;
          if (type === "notemora:size" && sizes.size < 2) {
            if (!validDimension(width) || !validDimension(height)) return;
            sizes.set(frame, { width, height });
            try {
              if (sizes.size === 2) clearInterval(timer);
              startCapture(id, frames, sizes);
            } catch (reason) {
              reject(reason);
            }
          }
          if (type === "notemora:resized" && sizes.size === 2) {
            if (retried) {
              reject(
                new Error(
                  "Размер страницы меняется. Обновите снимки после загрузки.",
                ),
              );
              return;
            }
            cancel();
            retried = true;
            id = crypto.randomUUID();
            timer = setInterval(measure, 200);
            measure();
            return;
          }
          if (type !== "notemora:pixels" || sizes.size !== 2) return;
          const size = sizes.get(frame)!;
          if (!matchesSize(image, size)) {
            reject(new Error("Не удалось снять страницу. Обновите снимки."));
            return;
          }
          blocks.set(frame, validBlocks(event.data.blocks));
          pixels.set(frame, image);
          if (pixels.size === 2)
            resolve([
              pixels.get(frames[0]!)!,
              pixels.get(frames[1]!)!,
              blocks.get(frames[0]!)!,
              blocks.get(frames[1]!)!,
            ]);
        },
        { signal },
      );
      measure();
    },
  );
}

export type ChangeArea = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  previousTop: number;
  removed?: boolean;
};

/** Сравниваем в координатах новой версии и не размножаем сдвиг на весь документ. */
export function highlight(
  a: ImageData,
  b: ImageData,
  create = (width: number, height: number) => new ImageData(width, height),
) {
  const offsets = alignment(a, b);
  const width = b.width;
  const height = Math.max(
    b.height,
    Math.min(a.height, a.height + offsets[b.height - 1]!),
  );
  const result = create(width, height);
  result.data.set(b.data);
  const regions: ChangeArea[] = [];
  let last = -100;
  for (let row = 0; row < b.height; row++) {
    const delta = offsets[row]!,
      old = row - delta;
    const shift = delta - (offsets[row - 1] ?? 0);
    let left = width,
      right = -1;
    if (shift < 0) {
      left = 0;
      right = width - 1;
    }
    for (let x = 0; x < width; x++) {
      const i = (old * width + x) * 4,
        j = (row * width + x) * 4;
      if (
        i < a.data.length &&
        Math.abs(a.data[i]! - b.data[j]!) <= 24 &&
        Math.abs(a.data[i + 1]! - b.data[j + 1]!) <= 24 &&
        Math.abs(a.data[i + 2]! - b.data[j + 2]!) <= 24
      )
        continue;
      left = Math.min(left, x);
      right = x;
    }
    if (right < 0) continue;
    if (row - last > 32)
      regions.push({
        left,
        right,
        top: row,
        bottom: row,
        previousTop: Math.max(0, old + Math.min(shift, 0)),
        removed: shift < 0,
      });
    const area = regions[regions.length - 1]!;
    area.left = Math.min(left, area.left);
    area.right = Math.max(right, area.right);
    area.bottom = row;
    last = row;
  }
  if (height > b.height) {
    regions.push({
      left: 0,
      right: width - 1,
      top: b.height,
      bottom: height - 1,
      previousTop: b.height - offsets[b.height - 1]!,
      removed: true,
    });
    for (let i = b.data.length; i < result.data.length; i += 4) {
      const stripe = (((i / 4) % width) + Math.floor(i / (4 * width))) % 16 < 3;
      result.data[i] = 255;
      result.data[i + 1] = stripe ? 196 : 235;
      result.data[i + 2] = stripe ? 210 : 240;
      result.data[i + 3] = 255;
    }
  }
  return { result, regions };
}
