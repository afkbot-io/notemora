import { useEffect, useRef, useState } from "react";
import { z } from "zod/mini";
import { request, message } from "./api";
import { Modal, Notice } from "./ui";

const diffSchema = z.object({
  added: z.array(z.string()),
  removed: z.array(z.string()),
  changed: z.array(z.string()),
  unchanged: z.number(),
});
const names = {
  added: "Добавлены",
  removed: "Удалены",
  changed: "Изменены",
} as const;

/** Оставляет контекст основной сборки и выделяет красным расхождения видимой части. */
function highlight(a: ImageData, b: ImageData, canvas: HTMLCanvasElement) {
  if (Math.abs(a.width - b.width) > 1 || Math.abs(a.height - b.height) > 1)
    throw new Error("Сравните области одного размера.");
  const width = Math.min(a.width, b.width),
    height = Math.min(a.height, b.height);
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas недоступен.");
  const result = ctx.createImageData(width, height);
  let count = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * a.width + x) * 4,
        j = (y * b.width + x) * 4,
        k = (y * width + x) * 4;
      const delta = Math.max(
        Math.abs(a.data[i]! - b.data[j]!),
        Math.abs(a.data[i + 1]! - b.data[j + 1]!),
        Math.abs(a.data[i + 2]! - b.data[j + 2]!),
      );
      if (delta > 24) {
        count++;
        result.data[k] = 228;
        result.data[k + 1] = 38;
        result.data[k + 2] = 72;
      } else {
        const gray = 105 + b.data[j]! * 0.55;
        result.data[k] = result.data[k + 1] = result.data[k + 2] = gray;
      }
      result.data[k + 3] = 255;
    }
  ctx.putImageData(result, 0, 0);
  return (100 * count) / (width * height);
}

export function VersionDiff({
  project,
  site,
  before,
  after,
  close,
}: {
  project: string;
  site: string;
  before: number;
  after: number;
  close: () => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [files, setFiles] = useState<z.infer<typeof diffSchema>>();
  const [error, setError] = useState("");
  const [note, setNote] = useState("Сравниваем видимые области…");
  const [done, setDone] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void request(
      "/v1/projects/" +
        project +
        "/sites/" +
        site +
        "/diff?before=" +
        before +
        "&after=" +
        after,
      diffSchema,
      { signal },
    )
      .then(setFiles)
      .catch((reason) => {
        if (!signal.aborted) setError(message(reason));
      });
    const frames = [
      ...document.querySelectorAll<HTMLIFrameElement>(".comparing iframe"),
    ];
    const id = crypto.randomUUID();
    if (frames.length !== 2 || frames.some((f) => !f.clientWidth)) {
      setNote(
        "Для сравнения пикселей откройте обе версии рядом на широком экране.",
      );
      return () => controller.abort();
    }
    const snapshots = new Map<number, ImageData>();
    const timer = setTimeout(
      () =>
        setNote("Снимки недоступны. Проверьте загрузку страниц и повторите."),
      9000,
    );
    window.addEventListener(
      "message",
      (event) => {
        const index = frames.findIndex((f) => f.contentWindow === event.source);
        if (
          index < 0 ||
          event.origin !== "null" ||
          event.data?.type !== "notemora:pixels" ||
          event.data.id !== id
        )
          return;
        const pixels: unknown = event.data.pixels;
        if (
          !(pixels instanceof ImageData) ||
          pixels.width * pixels.height > 4000000
        ) {
          clearTimeout(timer);
          setNote("Не удалось получить снимок одной из версий.");
          return;
        }
        snapshots.set(index, pixels);
        if (snapshots.size === 2 && ref.current) {
          clearTimeout(timer);
          try {
            const percent = highlight(
              snapshots.get(0)!,
              snapshots.get(1)!,
              ref.current,
            );
            setNote(
              percent
                ? "Красным отмечены отличия · " +
                    percent.toLocaleString("ru-RU", {
                      maximumFractionDigits: 3,
                    }) +
                    " % видимой области"
                : "В видимой области различий выше порога нет.",
            );
            setDone(true);
          } catch (reason) {
            setNote(message(reason));
          }
        }
      },
      { signal },
    );
    for (const frame of frames)
      frame.contentWindow?.postMessage({ type: "notemora:compare", id }, "*");
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [project, site, before, after]);
  return (
    <Modal title={"Различия · v" + before + " → v" + after} close={close}>
      <div className="diff-content">
        <p role="status">{note}</p>
        <canvas hidden={!done} ref={ref} aria-label="Подсветка изменений" />
        <p className="muted small">
          Сверьте маршрут и прокрутку. Снимки исключают поля ввода и приватные
          блоки. Динамические данные могут отличаться.
        </p>
        {error && <Notice>{error}</Notice>}
        {files && (
          <>
            <h3>Файлы сборки</h3>
            {(["changed", "added", "removed"] as const).map(
              (key) =>
                files[key].length > 0 && (
                  <details key={key} open>
                    <summary>
                      {names[key]} · {files[key].length}
                    </summary>
                    {files[key].map((path) => (
                      <code key={path}>{path}</code>
                    ))}
                  </details>
                ),
            )}
            <p>Без изменений · {files.unchanged}</p>
          </>
        )}
      </div>
    </Modal>
  );
}
