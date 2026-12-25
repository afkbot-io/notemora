/** По запросу родительского кабинета передаёт только видимые пиксели без полей и приватных узлов. */
export function listenForComparison(origin: string, signal: AbortSignal) {
  let pending = false;
  window.addEventListener(
    "message",
    async (event) => {
      if (
        pending ||
        event.source !== parent ||
        event.origin !== origin ||
        event.data?.type !== "notemora:compare" ||
        typeof event.data.id !== "string"
      )
        return;
      pending = true;
      const response = { type: "notemora:pixels", id: event.data.id };
      try {
        const { renderSandbox } = await import("./sandbox-capture");
        const { canvas } = await renderSandbox(
          innerWidth,
          innerHeight,
          scrollX,
          scrollY,
          1,
          null,
        );
        const pixels = canvas
          .getContext("2d")
          ?.getImageData(0, 0, canvas.width, canvas.height);
        if (!signal.aborted)
          parent.postMessage({ ...response, pixels }, origin);
      } catch {
        parent.postMessage(response, origin);
      } finally {
        pending = false;
      }
    },
    { signal },
  );
}
