import { useEffect, useState } from "react";
import type { z } from "zod/mini";
import { message, request } from "./api";

/** Прерывает устаревшие запросы и хранит результат вместе с адресом коллекции. */
export function useCollection<T>(
  path: string | null,
  schema: z.ZodMiniType<T>,
) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    path: string;
    data?: T;
    error?: string;
  }>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    void request(path, schema, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setResult({ path, data });
      })
      .catch((failure) => {
        if (!controller.signal.aborted)
          setResult({ path, error: message(failure) });
      });
    return () => controller.abort();
  }, [path, schema, revision]);
  const current = result?.path === path ? result : undefined;
  return {
    data: current?.data,
    error: current?.error,
    reload: () => setRevision((value) => value + 1),
  };
}
