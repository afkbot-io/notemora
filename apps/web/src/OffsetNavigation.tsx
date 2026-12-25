import { useState } from "react";
import { z } from "zod/mini";

export const nextOffsetSchema = z.nullable(z.int().check(z.nonnegative()));

/** Хранит посещённые смещения, не предполагая фиксированный размер страницы. */
export function useOffsetHistory() {
  const [history, setHistory] = useState<number[]>([0]);
  const offset = history.at(-1) ?? 0;
  return {
    offset,
    reset: () => setHistory([0]),
    back: () =>
      setHistory((items) => (items.length > 1 ? items.slice(0, -1) : items)),
    forward: (next: number) =>
      setHistory((items) =>
        next > (items.at(-1) ?? 0) ? [...items, next] : items,
      ),
  };
}

export function OffsetNavigation({
  pages,
  next,
}: {
  pages: ReturnType<typeof useOffsetHistory>;
  next?: number | null;
}) {
  return (
    <>
      {pages.offset > 0 && <button onClick={pages.back}>Назад</button>}
      {next != null && next > pages.offset && (
        <button onClick={() => pages.forward(next)}>Далее</button>
      )}
    </>
  );
}
