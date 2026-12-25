import {
  OffsetNavigation,
  useOffsetHistory,
  nextOffsetSchema,
} from "./OffsetNavigation";
import { useCollection } from "./useCollection";
import { useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod/mini";
import { date, message, request, siteReviewSchema } from "./api";
import { CopyButton, Modal, Notice } from "./ui";

const pageSchema = z.object({
  items: z.array(siteReviewSchema),
  nextOffset: nextOffsetSchema,
});

export function SiteReviews({
  projectId,
  siteId,
  reviewId,
  canManage,
  select,
  archived,
  setArchived,
  refresh,
}: {
  projectId: string;
  siteId: string;
  reviewId: string;
  canManage: boolean;
  select: (id: string) => void;
  archived: boolean;
  setArchived: (value: boolean) => void;
  refresh: () => Promise<void>;
}) {
  const base = "/v1/projects/" + projectId + "/reviews";
  const pages = useOffsetHistory();
  const query = new URLSearchParams({
    archived: String(archived),
    offset: String(pages.offset),
  });
  if (siteId) query.set("siteId", siteId);
  const list = useCollection(base + "?" + query, pageSchema, { onFocus: true });
  const detail = useCollection(
    reviewId ? base + "/" + reviewId : null,
    siteReviewSchema,
    { onFocus: true, interval: 30000 },
  );
  const current = detail.data;
  const page = list.data;
  const [error, setError] = useState("");
  const [action, setAction] = useState<"rename" | "close">();
  const [busy, setBusy] = useState(false);
  function changeArchive(value: boolean) {
    setArchived(value);
    pages.reset();
    setError("");
    select("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current || !action || busy) return;
    const name = new FormData(event.currentTarget).get("name");
    setBusy(true);
    setError("");
    try {
      const updated = await request(
        base + "/" + current.id + (action === "close" ? "/close" : ""),
        siteReviewSchema,
        action === "close"
          ? { method: "POST" }
          : { method: "PATCH", body: { name } },
      );
      detail.replace(updated);
      if (action === "close") {
        setArchived(true);
        pages.reset();
        await refresh();
      }
      list.reload();
      setAction(undefined);
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }

  const notice = error || detail.error || list.error;
  const items = page?.items ?? [];
  const link = new URL("/", location.origin);
  link.searchParams.set("project", projectId);
  if (current) link.searchParams.set("review", current.id);

  return (
    <section className="panel" aria-label="Проверки сайта">
      <div className="filters">
        <select
          aria-label="Состояние проверок"
          value={archived ? "archive" : "active"}
          onChange={(event) => changeArchive(event.target.value === "archive")}
        >
          <option value="active">Открытые проверки</option>
          <option value="archive">Архив проверок</option>
        </select>
        <select
          aria-label="Проверка сайта"
          value={reviewId}
          onChange={(event) => {
            setError("");
            select(event.target.value);
          }}
        >
          <option value="">
            {archived ? "Все закрытые проверки" : "Все обсуждения"}
          </option>
          {reviewId && !items.some(({ id }) => id === reviewId) && (
            <option value={reviewId}>
              {current?.name ?? "Проверка по ссылке"}
            </option>
          )}
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} · {date(item.createdAt)}
            </option>
          ))}
        </select>
        <OffsetNavigation pages={pages} next={page?.nextOffset} />
      </div>
      {!notice && (!page || (reviewId && !current)) && (
        <p className="busy" role="status">
          Загружаем проверки…
        </p>
      )}
      {current && (
        <>
          <h2>{current.name}</h2>
          <p className="muted">
            {current.closedAt
              ? "Закрыта " + date(current.closedAt) + " · "
              : ""}
            Версия {current.startedVersion}
            {current.siteVersion > current.startedVersion &&
              " → " + current.siteVersion}
          </p>
          <div className="inline-actions">
            {current.siteUrl && (
              <a className="button" href={current.siteUrl}>
                Открыть сайт
              </a>
            )}
            <CopyButton value={link.href}>
              Копировать ссылку на проверку
            </CopyButton>
            {canManage && !current.closedAt && (
              <>
                <button onClick={() => setAction("rename")}>
                  Переименовать
                </button>
                <button onClick={() => setAction("close")}>
                  Закрыть проверку
                </button>
              </>
            )}
          </div>
        </>
      )}
      {notice && !action && <Notice>{notice}</Notice>}
      {action && current && (
        <Modal
          title={
            action === "close" ? "Закрыть проверку" : "Переименовать проверку"
          }
          close={() => {
            if (!busy) setAction(undefined);
          }}
        >
          <form onSubmit={submit}>
            {action === "rename" ? (
              <label>
                Название
                <input
                  name="name"
                  defaultValue={current.name}
                  required
                  maxLength={160}
                  autoFocus
                />
              </label>
            ) : (
              <p>
                Комментарии останутся в архиве. Следующий комментарий начнёт
                новую проверку.
              </p>
            )}
            {error && <Notice>{error}</Notice>}
            <button className="primary" aria-busy={busy} disabled={busy}>
              {action === "close" ? "Закрыть проверку" : "Сохранить"}
            </button>
          </form>
        </Modal>
      )}
    </section>
  );
}
