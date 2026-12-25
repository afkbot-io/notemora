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

/** Согласует масштаб с кабинетом и снимает документ от начала, сохраняя прокрутку. */
export function listenForComparison(origin: string, signal: AbortSignal) {
  let pending = false;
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
      const width = Math.max(innerWidth, document.documentElement.scrollWidth),
        height = Math.max(innerHeight, document.documentElement.scrollHeight);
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
        type !== "notemora:compare" ||
        pending ||
        !validBounds(captureWidth, width, 16384) ||
        !validBounds(captureHeight, height, 32767) ||
        !Number.isFinite(scale) ||
        scale <= 0 ||
        scale > 1
      )
        return;
      pending = true;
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
        );
        const pixels = canvas
          .getContext("2d")
          ?.getImageData(
            0,
            0,
            canvas.width,
            Math.min(canvas.height, Math.floor(height * scale)),
          );
        canvas.width = 0;
        if (!signal.aborted)
          parent.postMessage({ ...response, pixels }, origin);
      } catch {
        if (!signal.aborted) parent.postMessage(response, origin);
      } finally {
        pending = false;
      }
    },
    { signal },
  );
}
