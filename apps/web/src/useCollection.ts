import { useEffect, useRef, useState } from "react";
import type { z } from "zod/mini";
import { message, request } from "./api";

/** Прерывает устаревшие запросы и хранит результат вместе с адресом коллекции. */
export function useCollection<T>(
  path: string | null,
  schema: z.ZodMiniType<T>,
  {
    onFocus = false,
    interval,
    delay = 0,
  }: { onFocus?: boolean; interval?: number; delay?: number } = {},
) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    path: string;
    data?: T;
    error?: string;
  }>();
  const active = useRef<AbortController | null>(null);
  const currentPath = useRef<string | null>(null);
  useEffect(() => {
    currentPath.current = path;
    if (!path) return;
    const load = () => {
      if (active.current || (onFocus && document.hidden)) return;
      const controller = new AbortController();
      active.current = controller;
      void request(path, schema, { signal: controller.signal })
        .then((data) => {
          if (!controller.signal.aborted) setResult({ path, data });
        })
        .catch((failure) => {
          if (!controller.signal.aborted)
            setResult({ path, error: message(failure) });
        })
        .finally(() => {
          if (active.current === controller) active.current = null;
        });
    };
    const start = delay ? window.setTimeout(load, delay) : undefined;
    if (!delay) load();
    if (onFocus) window.addEventListener("focus", load);
    const timer = interval ? window.setInterval(load, interval) : undefined;
    return () => {
      currentPath.current = null;
      if (start !== undefined) window.clearTimeout(start);
      active.current?.abort();
      active.current = null;
      if (onFocus) window.removeEventListener("focus", load);
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [path, schema, revision, onFocus, interval, delay]);
  const current = result?.path === path ? result : undefined;
  function update(transform: (previous: T | undefined) => T | undefined) {
    if (!path || currentPath.current !== path) return;
    active.current?.abort();
    active.current = null;
    setResult((previous) => ({
      path,
      data: transform(previous?.path === path ? previous.data : undefined),
    }));
  }
  return {
    isCurrent: () => currentPath.current === path,
    data: current?.data,
    error: current?.error,
    update,
    replace: (data: T) => update(() => data),
    reload: () => setRevision((value) => value + 1),
  };
}
