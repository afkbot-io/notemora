import type { RefObject } from "react";
import type { ProjectMember, Site, Thread } from "./api";
import { sourceLink } from "./thread-links";
import { sourceName } from "./ThreadGroups";
import { Notice } from "./ui";

/** Показывает контекст обсуждения и доступные действия с назначением. */
export function ThreadHeader({
  thread,
  sitesById,
  detailTitle,
  canAssign,
  rosterReady,
  busy,
  assign,
  candidates,
  rosterError,
  reviewId,
  openReview,
}: {
  thread: Thread;
  sitesById: Map<string, Site>;
  detailTitle: RefObject<HTMLHeadingElement | null>;
  canAssign: boolean;
  rosterReady: boolean;
  busy: boolean;
  assign: (id: string) => Promise<void>;
  candidates: ProjectMember[];
  rosterError: string;
  reviewId: string;
  openReview: (id: string) => void;
}) {
  const linkedSite = thread.context.siteId
    ? sitesById.get(thread.context.siteId)
    : undefined;
  return (
    <header className="detail-header">
      <p className="thread-location">
        {sourceName(thread, sitesById)} / {thread.context.pageTitle}
      </p>
      <h2 ref={detailTitle} tabIndex={-1}>
        {thread.anchor.label}
      </h2>
      {canAssign && !thread.reviewClosed && rosterReady ? (
        <div className="thread-assignee">
          <label htmlFor="thread-assignee">Ответственный</label>
          <select
            id="thread-assignee"
            value={thread.assignee?.id ?? ""}
            disabled={busy}
            onChange={(event) => void assign(event.target.value)}
          >
            <option value="">Без ответственного</option>
            {thread.assignee &&
              !candidates.some(({ id }) => id === thread.assignee?.id) && (
                <option value={thread.assignee.id} disabled>
                  {thread.assignee.name}
                </option>
              )}
            {candidates.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </select>
        </div>
      ) : (
        thread.assignee && (
          <p className="thread-location">
            Ответственный · {thread.assignee.name}
          </p>
        )
      )}
      {canAssign && rosterError && <Notice>{rosterError}</Notice>}
      <div className="detail-meta">
        {thread.reviewId && thread.reviewId !== reviewId && (
          <button
            className="text-button"
            onClick={() => {
              openReview(thread.reviewId ?? "");
            }}
          >
            Открыть проверку
          </button>
        )}
        {thread.context.build && <span>Сборка {thread.context.build}</span>}
        {thread.context.url && linkedSite?.url !== null && (
          <a href={sourceLink(thread)} target="_blank" rel="noreferrer">
            {thread.context.surface === "site"
              ? "Открыть блок"
              : "Открыть страницу"}
          </a>
        )}
        {thread.context.sitePath && (
          <span className="thread-route">{thread.context.sitePath}</span>
        )}
      </div>
      <details className="thread-anchor">
        <summary>Привязка элемента</summary>
        <code>{thread.anchor.selector}</code>
      </details>
    </header>
  );
}
