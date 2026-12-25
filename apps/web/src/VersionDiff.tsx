import { useEffect, useRef, useState } from "react";
import { z } from "zod/mini";
import { message } from "./api";
import { highlight, snapshots } from "./page-comparison";
import { useCollection } from "./useCollection";
import { Icon } from "./Icon";
import { Notice } from "./ui";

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

type Versions = {
  site: string;
  project: string;
  before: number;
  after: number;
};

function useFiles({ site, project, before, after }: Versions) {
  const files = useCollection(
    "/v1/projects/" +
      project +
      "/sites/" +
      site +
      "/diff?before=" +
      before +
      "&after=" +
      after,
    diffSchema,
  );
  return files;
}
function Files({ files }: { files: ReturnType<typeof useFiles> }) {
  if (files.error) return <Notice>{files.error}</Notice>;
  if (!files.data)
    return (
      <span className="busy" role="status">
        Файлы…
      </span>
    );
  const data = files.data;
  return (
    <aside className="diff-files" aria-label="Файлы сборки">
      {(["changed", "added", "removed"] as const).map(
        (key) =>
          data[key].length > 0 && (
            <div key={key}>
              <strong>
                {names[key]} · {data[key].length}
              </strong>
              {data[key].map((path) => (
                <code key={path}>{path}</code>
              ))}
            </div>
          ),
      )}
      <p>Без изменений · {data.unchanged}</p>
    </aside>
  );
}

function paint(
  canvas: HTMLCanvasElement | null,
  image: ImageData,
  height: number,
) {
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) throw new Error("Снимок недоступен.");
  canvas.width = image.width;
  canvas.height = height;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, image.height, image.width, height - image.height);
  ctx.putImageData(image, 0, 0);
  return ctx;
}

export function VersionDiff(props: Versions) {
  const files = useFiles(props);
  const [showFiles, setShowFiles] = useState(false);
  const left = useRef<HTMLCanvasElement>(null),
    right = useRef<HTMLCanvasElement>(null),
    marked = useRef<HTMLCanvasElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [scrollable, setScrollable] = useState(false);
  useEffect(() => {
    const viewport = scroll.current;
    const image = marked.current;
    if (!viewport || !image) return;
    const observer = new ResizeObserver(() =>
      setScrollable(viewport.scrollHeight > viewport.clientHeight + 1),
    );
    observer.observe(viewport);
    observer.observe(image);
    return () => observer.disconnect();
  }, []);
  const [revision, setRevision] = useState(0);
  const [overlay, setOverlay] = useState(false);
  const [mix, setMix] = useState(50);
  const [error, setError] = useState("");
  const [rows, setRows] = useState<number[]>();
  const [index, setIndex] = useState(-1);
  useEffect(() => {
    const controller = new AbortController();
    snapshots(controller.signal)
      .then(([a, b]) => {
        if (controller.signal.aborted) return;
        const { result, regions } = highlight(a, b);
        paint(left.current, a, result.height);
        paint(right.current, b, result.height);
        const ctx = paint(marked.current, result, result.height);
        ctx.strokeStyle = "#e32654";
        ctx.lineWidth = 2;
        ctx.fillStyle = "rgba(226,38,84,.05)";
        for (const area of regions) {
          const x = Math.max(1, area.left - 24),
            y = Math.max(1, area.top - 6);
          ctx.beginPath();
          ctx.roundRect(
            x,
            y,
            Math.min(result.width - 1, area.right + 25) - x,
            Math.min(result.height - 1, area.bottom + 7) - y,
            5,
          );
          ctx.fill();
          ctx.stroke();
        }
        setRows(regions.map((area) => area.top));
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          setRows(undefined);
          setError(message(reason));
        }
      })
      .finally(() => controller.abort());
    return () => controller.abort();
  }, [revision]);
  useEffect(() => {
    let timer: number | undefined;
    function resize() {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        setIndex(-1);
        setError("");
        setRevision((v) => v + 1);
      }, 250);
    }
    window.addEventListener("resize", resize);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("resize", resize);
    };
  }, []);
  function jump(direction: number) {
    const el = scroll.current;
    if (!el || !rows?.length || !marked.current) return;
    const next =
      index < 0
        ? direction > 0
          ? 0
          : rows.length - 1
        : (index + direction + rows.length) % rows.length;
    setIndex(next);
    el.scrollTop =
      (rows[next]! * el.clientWidth) / marked.current.width -
      el.clientHeight * 0.25;
  }
  return (
    <section className="diff-view" aria-label="Различия версий">
      <div className="diff-tools">
        <strong>
          v{props.before} → v{props.after}
        </strong>
        <div className="view-switch">
          <button aria-pressed={!overlay} onClick={() => setOverlay(false)}>
            Подсветка
          </button>
          <button aria-pressed={overlay} onClick={() => setOverlay(true)}>
            Наложение
          </button>
        </div>
        {rows &&
          (overlay ? (
            <label className="diff-mix">
              v{props.before}
              <input
                aria-label="Доля основной версии"
                type="range"
                min="0"
                max="100"
                value={mix}
                onChange={(e) => setMix(Number(e.target.value))}
              />
              v{props.after}
            </label>
          ) : (
            <div className="diff-jump" role="status">
              {rows.length && !scrollable ? (
                <>
                  <span className="diff-key" />
                  {rows.length === 1
                    ? "1 изменение"
                    : "Участков · " + rows.length}
                </>
              ) : rows.length === 1 ? (
                <button
                  className="single-change"
                  aria-label="Следующее изменение"
                  onClick={() => jump(1)}
                >
                  <span className="diff-key" />К изменению <Icon name="down" />
                </button>
              ) : rows.length ? (
                <>
                  <span className="diff-key" />
                  {index < 0
                    ? "Участков · " + rows.length
                    : index + 1 + " / " + rows.length}
                  <button
                    aria-label="Предыдущее изменение"
                    onClick={() => jump(-1)}
                  >
                    <Icon name="up" />
                  </button>
                  <button
                    aria-label="Следующее изменение"
                    onClick={() => jump(1)}
                  >
                    <Icon name="down" />
                  </button>
                </>
              ) : (
                "Снимки совпадают"
              )}
            </div>
          ))}
        <button
          aria-label="Обновить снимки"
          title="Обновить снимки"
          disabled={!rows && !error}
          onClick={() => {
            setIndex(-1);
            setRows(undefined);
            setError("");
            setRevision((v) => v + 1);
          }}
        >
          <Icon name="refresh" />
        </button>
        <button
          className="files-toggle"
          aria-expanded={showFiles}
          onClick={() => setShowFiles((v) => !v)}
        >
          Файлы
          {files.data &&
            " · " +
              (files.data.changed.length +
                files.data.removed.length +
                files.data.added.length)}
        </button>
      </div>
      <div className="diff-body">
        {showFiles && <Files files={files} />}
        <div
          className="diff-scroll"
          ref={scroll}
          tabIndex={0}
          aria-label="Снимки страниц"
        >
          {!rows &&
            (error ? (
              <Notice>{error}</Notice>
            ) : (
              <p className="busy" role="status">
                Сравниваем страницы…
              </p>
            ))}
          <div className="diff-stack" hidden={!rows}>
            <canvas
              ref={left}
              aria-label={"Версия " + props.before}
              hidden={!overlay}
            />
            <canvas
              ref={right}
              aria-label={"Версия " + props.after}
              hidden={!overlay}
              style={{ opacity: mix / 100 }}
            />
            <canvas
              ref={marked}
              aria-label="Подсветка изменений"
              hidden={overlay}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
