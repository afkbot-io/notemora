import { inspectElements } from "./inspection";
/** Приложения с ленивыми модулями явно сообщают, когда готово содержимое экрана. */
function pageReady() {
  return (
    document.documentElement.dataset.notemoraReady !== "false" &&
    document.readyState === "complete" &&
    document.fonts.status === "loaded"
  );
}

function validBounds(
  value: unknown,
  min: number,
  max: number,
): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= min &&
    value <= max
  );
}

function validScale(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= 1
  );
}

function pageSize() {
  return {
    width: Math.max(innerWidth, document.documentElement.scrollWidth),
    height: Math.max(innerHeight, document.documentElement.scrollHeight),
  };
}

function syncPosition(
  origin: string,
  data: { type: string; id: string; left: number; top: number },
) {
  const { id, type, left, top } = data;
  if (type === "notemora:read-position") {
    parent.postMessage(
      { type: "notemora:position", id, left: scrollX, top: scrollY },
      origin,
    );
  } else if (Number.isFinite(left) && Number.isFinite(top)) {
    window.scrollTo({ left, top, behavior: "instant" });
  }
}

/** Сообщаем только о первом действии пользователя в неактивной панели.
 * Программная прокрутка, восстановление позиции и смена размера не меняют источник. */
function watchInput(origin: string, signal: AbortSignal) {
  let subscription: AbortController | undefined;
  signal.addEventListener("abort", () => subscription?.abort(), { once: true });
  return (enabled: boolean) => {
    subscription?.abort();
    if (!enabled) return;
    const controller = new AbortController();
    subscription = controller;
    const report = (event: Event) => {
      if (!event.isTrusted) return;
      controller.abort();
      parent.postMessage({ type: "notemora:interaction" }, origin);
    };
    for (const name of [
      "pointerdown",
      "wheel",
      "touchmove",
      "keydown",
      "click",
    ])
      window.addEventListener(name, report, {
        signal: controller.signal,
        passive: true,
        capture: true,
      });
  };
}

/** Согласует масштаб с кабинетом и снимает документ от начала, сохраняя прокрутку. */
export function listenForComparison(
  origin: string,
  signal: AbortSignal,
  screenshots: boolean,
) {
  const watch = watchInput(origin, signal);
  let pending: { id: string; controller: AbortController } | undefined;
  signal.addEventListener("abort", () => pending?.controller.abort(), {
    once: true,
  });
  window.addEventListener(
    "message",
    async (event) => {
      if (
        event.source !== parent ||
        event.origin !== origin ||
        typeof event.data?.id !== "string"
      )
        return;
      const { id, type, scale, captureHeight, captureWidth } = event.data;
      if (type === "notemora:watch-input") {
        watch(event.data.enabled === true);
        return;
      }
      if (type === "notemora:cancel") {
        if (pending?.id === id) pending?.controller.abort();
        return;
      }
      if (type === "notemora:read-position" || type === "notemora:scroll-to") {
        syncPosition(origin, event.data);
        return;
      }
      if (!screenshots) return;
      if (type !== "notemora:measure" && type !== "notemora:compare") return;
      const { width, height } = pageSize();
      if (type === "notemora:measure") {
        if (!pending && pageReady())
          parent.postMessage(
            { type: "notemora:size", id, width, height },
            origin,
          );
        return;
      }
      if (
        !pageReady() ||
        (event.data.measuredHeight !== undefined &&
          (event.data.measuredHeight !== height ||
            event.data.measuredWidth !== width))
      ) {
        parent.postMessage({ type: "notemora:resized", id }, origin);
        return;
      }
      if (
        pending ||
        !validBounds(captureWidth, width, 16384) ||
        !validBounds(captureHeight, height, 32767) ||
        !validScale(scale)
      )
        return;
      const controller = new AbortController();
      pending = { id, controller };
      const response = { type: "notemora:pixels", id };
      try {
        const { renderSandbox } = await import("./sandbox-capture");
        // Одинаковая высота SVG исключает разное округление при масштабировании текста.
        const { canvas } = await renderSandbox(
          captureWidth,
          captureHeight,
          0,
          0,
          scale,
          null,
          "comparison",
          controller.signal,
        );
        const current = pageSize();
        if (
          !pageReady() ||
          current.width !== width ||
          current.height !== height
        ) {
          canvas.width = 0;
          if (!controller.signal.aborted)
            parent.postMessage({ type: "notemora:resized", id }, origin);
          return;
        }
        const pixels = canvas
          .getContext("2d")
          ?.getImageData(
            0,
            0,
            canvas.width,
            Math.min(canvas.height, Math.floor(height * scale)),
          );
        canvas.width = 0;
        if (!controller.signal.aborted)
          parent.postMessage(
            {
              ...response,
              pixels,
              blocks: inspectElements(scale).map(({ anchor, ...item }) => item),
            },
            origin,
            pixels ? [pixels.data.buffer] : [],
          );
      } catch {
        if (!controller.signal.aborted) parent.postMessage(response, origin);
      } finally {
        pending = undefined;
      }
    },
    { signal },
  );
}
