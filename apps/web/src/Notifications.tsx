import { useEffect, useState } from "react";
import { z } from "zod";
import { date, message, request } from "./api";
import { Empty, Notice } from "./ui";

const schema = z.array(
  z.object({
    id: z.string(),
    kind: z.enum(["assigned", "comment"]),
    createdAt: z.string(),
    readAt: z.string().nullable(),
    projectId: z.string(),
    threadId: z.string(),
    reviewId: z.string().nullable(),
    title: z.string(),
  }),
);

export default function Notifications({ projectId }: { projectId: string }) {
  const [items, setItems] = useState<z.infer<typeof schema>>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    const load = () => {
      if (document.hidden || loading) return;
      loading = true;
      void request(
        "/notifications?projectId=" + encodeURIComponent(projectId),
        schema,
        { signal: controller.signal },
      )
        .then((result) => {
          if (!controller.signal.aborted) {
            setItems(result);
            setError("");
          }
        })
        .catch((error) => {
          if (!controller.signal.aborted) setError(message(error));
        })
        .finally(() => {
          loading = false;
        });
    };
    load();
    window.addEventListener("focus", load);
    return () => {
      controller.abort();
      window.removeEventListener("focus", load);
    };
  }, [projectId]);

  async function mark(id: string) {
    try {
      await request("/notifications/" + id + "/read", z.undefined(), {
        method: "POST",
      });
      setItems((items) =>
        items?.map((row) =>
          row.id === id ? { ...row, readAt: new Date().toISOString() } : row,
        ),
      );
    } catch (error) {
      setError(message(error));
    }
  }

  return (
    <>
      {error && <Notice>{error}</Notice>}
      {!items && !error && <p role="status">Загрузка…</p>}
      {items?.length === 0 && <Empty title="Уведомлений пока нет" />}
      {items?.map((item) => {
        const query = new URLSearchParams({
          project: item.projectId,
          thread: item.threadId,
        });
        if (item.reviewId) query.set("review", item.reviewId);
        return (
          <article className="panel" key={item.id}>
            <p className="muted small">
              {item.kind === "assigned" ? "Назначено вам" : "Новый комментарий"}{" "}
              · {date(item.createdAt)}
            </p>
            <div className="inline-actions">
              <a href={"/?" + query}>{item.title}</a>
              {!item.readAt && (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => void mark(item.id)}
                >
                  Отметить прочитанным
                </button>
              )}
            </div>
          </article>
        );
      })}
    </>
  );
}
