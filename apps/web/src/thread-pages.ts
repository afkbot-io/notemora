import { z } from "zod/mini";
import { compareThreadActivity } from "./thread-links";
import { message, request, threadSchema } from "./api";
import type { Thread } from "./api";

const pageSchema = z.object({
  threads: z.array(threadSchema),
  nextCursor: z.nullable(z.string()),
});
/** Повторно загружает открытые страницы и сохраняет курсор для следующей порции. */
export async function loadThreadPages(
  {
    actualId,
    search,
    surface,
    siteId,
    reviewId,
    archived,
    assignee,
    status,
  }: {
    actualId: string;
    search: string;
    surface: string;
    siteId: string;
    reviewId: string;
    archived: boolean;
    assignee: string;
    status: string;
  },
  wanted: number,
  appendCursor?: string,
  signal?: AbortSignal,
) {
  let cursor: string | null = appendCursor ?? null;
  const unique = new Map<string, Thread>();
  let count = 0;

  do {
    const query = new URLSearchParams({ search });
    if (surface) query.set("surface", surface);
    if (surface === "site" && siteId) query.set("siteId", siteId);
    if (reviewId) query.set("reviewId", reviewId);
    else if (archived) query.set("archived", "true");
    if (assignee) query.set("assignee", assignee);
    if (status) query.set("status", status);
    if (cursor) query.set("cursor", cursor);
    const data = await request(
      `/v1/projects/${actualId}/threads?${query}`,
      pageSchema,
      { signal },
    );
    for (const thread of data.threads)
      if (!unique.has(thread.id)) unique.set(thread.id, thread);
    cursor = data.nextCursor;
    count++;
  } while (cursor && count < wanted);
  return { loaded: [...unique.values()], cursor, count };
}

/** При дозагрузке сохраняет актуальную запись первой страницы и позицию обсуждения по ссылке. */
export function mergeThreads(previous: Thread[], loaded: Thread[]) {
  const shown = new Set(previous.map(({ id }) => id));
  return [...previous, ...loaded.filter(({ id }) => !shown.has(id))].sort(
    compareThreadActivity,
  );
}

/** Подгружает обсуждение по прямой ссылке, сохраняя список при недоступном сообщении. */
export async function includeLinkedThread(
  loaded: Thread[],
  projectId: string,
  deepLink: string,
  reviewId: string,
  signal?: AbortSignal,
) {
  if (
    !deepLink ||
    signal?.aborted ||
    loaded.some((thread) => thread.id === deepLink)
  )
    return "";
  try {
    const item = await request(
      `/v1/projects/${projectId}/threads/${deepLink}`,
      threadSchema,
      { signal },
    );
    if (!reviewId || item.reviewId === reviewId) {
      loaded.push(item);
      loaded.sort(compareThreadActivity);
    }
    return "";
  } catch (error) {
    return message(error);
  }
}
