import { useEffect, useRef, useState, type RefObject } from "react";

type Position = { left: number; top: number };
type Comparison = { version: number; target: string };

function scrollFrame(frame: Window, position: Position) {
  frame.postMessage(
    { type: "notemora:scroll-to", id: crypto.randomUUID(), ...position },
    "*",
  );
}

/** Одноразовая синхронизация без подписки на события прокрутки сайта. */
export function usePageSync(
  primary: RefObject<HTMLIFrameElement | null>,
  comparison: Comparison | undefined,
  navigate: (next: Comparison) => void,
) {
  const secondary = useRef<HTMLIFrameElement>(null);
  const route = useRef("");
  const pending = useRef<{ comparison: Comparison; position: Position } | null>(
    null,
  );
  const active = useRef<AbortController | null>(null);
  const [error, setError] = useState(false);
  const [reading, setReading] = useState(false);
  useEffect(() => {
    setReading(false);
    setError(false);
    return () => {
      active.current?.abort();
      route.current = "";
    };
  }, [comparison]);

  function synchronize(target: string) {
    const source = primary.current?.contentWindow;
    const dest = secondary.current?.contentWindow;
    if (!source || !dest || !comparison) {
      setError(true);
      return;
    }
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const id = crypto.randomUUID();
    setReading(true);
    setError(false);
    const timer = setTimeout(() => {
      controller.abort();
      setReading(false);
      setError(true);
    }, 2000);
    controller.signal.addEventListener("abort", () => clearTimeout(timer), {
      once: true,
    });
    window.addEventListener(
      "message",
      (event) => {
        if (
          event.origin !== "null" ||
          event.source !== source ||
          event.data?.type !== "notemora:position" ||
          event.data.id !== id
        )
          return;
        const { left, top } = event.data;
        if (!Number.isFinite(left) || !Number.isFinite(top)) return;
        controller.abort();
        setReading(false);
        if (dest !== secondary.current?.contentWindow) return;
        if (route.current === target) {
          scrollFrame(dest, { left, top });
          return;
        }
        const next = { version: comparison.version, target };
        pending.current = { comparison: next, position: { left, top } };
        navigate(next);
      },
      { signal: controller.signal },
    );
    source.postMessage({ type: "notemora:read-position", id }, "*");
  }
  function loaded(frame: HTMLIFrameElement) {
    const job = pending.current;
    pending.current = null;
    if (job && job.comparison === comparison && frame.contentWindow)
      scrollFrame(frame.contentWindow, job.position);
  }
  return { secondary, route, synchronize, loaded, error, reading };
}
