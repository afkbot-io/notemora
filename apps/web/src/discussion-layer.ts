import { useLayoutEffect, useRef, type RefObject } from "react";

/** Поверх снимка показываем только панель виджета новой версии. */
export function useDiscussionLayer(
  frame: RefObject<HTMLIFrameElement | null>,
  active: boolean,
  left: number | undefined,
  revision: number,
  route: number,
) {
  const request = useRef("");
  useLayoutEffect(() => {
    const el = frame.current;
    if (!active || !el) return;
    function hide() {
      el?.classList.remove("with-discussion");
      el?.style.removeProperty("clip-path");
    }
    function receive(event: MessageEvent) {
      if (
        !el ||
        event.source !== el.contentWindow ||
        event.origin !== "null" ||
        !request.current
      )
        return;
      const data = event.data;
      if (data?.type !== "notemora:panel" || data.id !== request.current)
        return;
      if (!data.rect) {
        hide();
        request.current = "";
        return;
      }
      const { x, y, width, height } = data.rect;
      if (
        ![x, y, width, height].every(Number.isFinite) ||
        width <= 0 ||
        height <= 0
      )
        return;
      const bottom = Math.max(0, el.clientHeight - y - height),
        right = Math.max(0, el.clientWidth - x - width);
      el.style.clipPath =
        "inset(" +
        Math.max(0, y) +
        "px " +
        right +
        "px " +
        bottom +
        "px " +
        Math.max(0, x) +
        "px round 14px)";
      el.classList.add("with-discussion");
    }
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
      hide();
      if (request.current)
        el.contentWindow?.postMessage(
          { type: "notemora:dismiss", id: request.current },
          "*",
        );
      request.current = "";
    };
  }, [frame, active, left, revision, route]);
  return (key: string | undefined, summary: string) => {
    request.current = crypto.randomUUID();
    frame.current?.contentWindow?.postMessage(
      { type: "notemora:discuss", id: request.current, key, summary },
      "*",
    );
  };
}
