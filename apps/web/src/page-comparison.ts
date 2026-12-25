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
  return new Promise<[ImageData, ImageData]>((resolve, reject) => {
    let id = crypto.randomUUID();
    let retried = false;
    const sizes = new Map<Window, Size>();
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
        pixels.set(frame, image);
        if (pixels.size === 2)
          resolve([pixels.get(frames[0]!)!, pixels.get(frames[1]!)!]);
      },
      { signal },
    );
    measure();
  });
}

/** Подсвечивает отличия и объединяет близкие строки для навигации. */
export function highlight(a: ImageData, b: ImageData) {
  const width = a.width,
    height = Math.max(a.height, b.height);
  const result = new ImageData(width, height);
  const regions: {
    left: number;
    right: number;
    top: number;
    bottom: number;
  }[] = [];
  let last = -100;
  for (let i = 0; i < result.data.length; i += 4) {
    // Удалённый конец старой страницы остаётся только на исходном снимке.
    if (i >= b.data.length) {
      const row = Math.floor(i / (4 * width));
      if (i === b.data.length)
        regions.push({
          left: 0,
          right: width - 1,
          top: row,
          bottom: height - 1,
        });
      const stripe = (((i / 4) % width) + row) % 16 < 3;
      result.data[i] = 255;
      result.data[i + 1] = stripe ? 196 : 235;
      result.data[i + 2] = stripe ? 210 : 240;
      result.data[i + 3] = 255;
      continue;
    }
    const changed =
      i >= a.data.length ||
      Math.max(
        Math.abs(a.data[i]! - b.data[i]!),
        Math.abs(a.data[i + 1]! - b.data[i + 1]!),
        Math.abs(a.data[i + 2]! - b.data[i + 2]!),
      ) > 24;
    if (changed) {
      const row = Math.floor(i / (4 * width));
      const x = (i / 4) % width;
      if (row - last > 32)
        regions.push({ left: x, right: x, top: row, bottom: row });
      const area = regions[regions.length - 1]!;
      area.bottom = row;
      area.left = Math.min(area.left, x);
      area.right = Math.max(area.right, x);
      last = row;
    }
    for (let k = 0; k < 3; k++) {
      const channel = b.data[i + k]!;
      result.data[i + k] = changed
        ? channel * 0.84 + (k === 0 ? 40 : k === 1 ? 8 : 18)
        : channel;
    }
    result.data[i + 3] = 255;
  }
  return { result, regions };
}
