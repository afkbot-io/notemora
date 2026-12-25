import { useEffect, useRef, useState, type RefObject } from "react";

type Position = { left: number; top: number };
type Comparison = { version: number; target: string };

function scrollFrame(frame: Window, position: Position) {
  frame.postMessage(
    { type: "notemora:scroll-to", id: crypto.randomUUID(), ...position },
    "*",
  );
}

function watch(frame: HTMLIFrameElement | null, enabled: boolean) {
  frame?.contentWindow?.postMessage(
    { type: "notemora:watch-input", enabled, id: crypto.randomUUID() },
    "*",
  );
}

/** Наблюдаем только за панелью, которая может стать новым источником. */
function useDirection(
  primary: RefObject<HTMLIFrameElement | null>,
  secondary: RefObject<HTMLIFrameElement | null>,
  version?: number,
) {
  const [fromLeft, setFromLeft] = useState(false);
  useEffect(() => {
    setFromLeft(false);
    if (!version) return;
    const receive = (event: MessageEvent) => {
      if (
        event.origin !== "null" ||
        event.data?.type !== "notemora:interaction"
      )
        return;
      if (event.source === secondary.current?.contentWindow) {
        setFromLeft(true);
        watch(primary.current, true);
      } else if (event.source === primary.current?.contentWindow) {
        setFromLeft(false);
        watch(secondary.current, true);
      }
    };
    window.addEventListener("message", receive);
    watch(secondary.current, true);

    return () => {
      window.removeEventListener("message", receive);
      watch(primary.current, false);
    };
  }, [primary, secondary, version]);
  return fromLeft;
}

/** Переносит положение из последней активной панели в противоположную. */
export function usePageSync(
  primary: RefObject<HTMLIFrameElement | null>,
  comparison: Comparison | undefined,
  navigate: (next: Comparison) => void,
  openPrimary: (target: string, signal: AbortSignal) => Promise<void>,
) {
  const secondary = useRef<HTMLIFrameElement>(null);
  const fromLeft = useDirection(primary, secondary, comparison?.version);
  const route = useRef("");
  const pending = useRef<{
    comparison: Comparison;
    position: Position;
    toPrimary: boolean;
  } | null>(null);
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

  function synchronize(mainRoute: string) {
    const source = (fromLeft ? secondary : primary).current?.contentWindow;
    const destination = fromLeft ? primary : secondary;
    const dest = destination.current?.contentWindow;
    const target = fromLeft ? route.current : mainRoute;
    if (!source || !dest || !comparison || !target || !route.current) {
      setError(true);
      return;
    }
    readPosition(source, ({ left, top }) => {
      if (dest !== destination.current?.contentWindow) return;
      if (route.current === mainRoute) {
        scrollFrame(dest, { left, top });
        return;
      }
      if (fromLeft) {
        const request = new AbortController();
        active.current = request;
        setReading(true);
        void openPrimary(target, request.signal)
          .then(() => {
            if (!request.signal.aborted)
              pending.current = {
                comparison,
                position: { left, top },
                toPrimary: true,
              };
          })
          .catch(() => {
            if (!request.signal.aborted) setError(true);
          })
          .finally(() => {
            if (!request.signal.aborted) setReading(false);
          });
        return;
      }
      const next = { version: comparison.version, target };
      pending.current = {
        comparison: next,
        position: { left, top },
        toPrimary: false,
      };
      navigate(next);
    });
  }
  function readPosition(
    source: Window,
    done: (position: Position) => void,
    fallback?: () => void,
  ) {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const id = crypto.randomUUID();
    setReading(true);
    setError(false);
    const timer = setTimeout(
      () => {
        controller.abort();
        setReading(false);
        if (fallback) fallback();
        else setError(true);
      },
      fallback ? 300 : 2000,
    );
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
        done({ left, top });
      },
      { signal: controller.signal },
    );
    source.postMessage({ type: "notemora:read-position", id }, "*");
  }

  /** Переносит прокрутку при смене живых страниц и их снимков. */
  function toggleSnapshots(
    enabled: boolean,
    viewport: HTMLDivElement | null,
    position: RefObject<number>,
    update: (enabled: boolean) => void,
  ) {
    if (enabled) {
      if (
        viewport &&
        viewport.querySelector("canvas:not([hidden])")?.clientWidth
      ) {
        position.current = viewport.scrollTop;
        for (const ref of [primary, secondary]) {
          const frame = ref.current?.contentWindow;
          if (frame) scrollFrame(frame, { left: 0, top: position.current });
        }
      }
      update(false);
      return;
    }
    const source = (fromLeft ? secondary : primary).current?.contentWindow;
    if (!source) {
      update(true);
      return;
    }
    readPosition(
      source,
      ({ top }) => {
        position.current = top;
        update(true);
      },
      () => update(true),
    );
  }
  function loaded(frame: HTMLIFrameElement) {
    const toPrimary = frame === primary.current;
    if (comparison && fromLeft === toPrimary) watch(frame, true);
    const job = pending.current;
    if (!job || job.toPrimary !== toPrimary) return;
    pending.current = null;
    if (job.comparison === comparison && frame.contentWindow)
      scrollFrame(frame.contentWindow, job.position);
  }
  return {
    fromLeft,
    secondary,
    route,
    synchronize,
    loaded,
    error,
    reading,
    toggleSnapshots,
  };
}
