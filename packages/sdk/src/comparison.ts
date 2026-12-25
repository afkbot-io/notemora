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

/** Согласует масштаб с кабинетом и снимает документ от начала, сохраняя прокрутку. */
export function listenForComparison(
  origin: string,
  signal: AbortSignal,
  screenshots: boolean,
) {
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
        if (
          !pending &&
          document.readyState === "complete" &&
          document.fonts.status === "loaded"
        )
          parent.postMessage(
            { type: "notemora:size", id, width, height },
            origin,
          );
        return;
      }
      if (
        event.data.measuredHeight !== undefined &&
        (event.data.measuredHeight !== height ||
          event.data.measuredWidth !== width)
      ) {
        parent.postMessage({ type: "notemora:resized", id }, origin);
        return;
      }
      if (
        pending ||
        !validBounds(captureWidth, width, 16384) ||
        !validBounds(captureHeight, height, 32767) ||
        !Number.isFinite(scale) ||
        scale <= 0 ||
        scale > 1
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
        if (current.width !== width || current.height !== height) {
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
            { ...response, pixels },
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
