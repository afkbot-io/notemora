import { useState } from "react";
import { z } from "zod/mini";
/** Разбирает параметры прямой ссылки при открытии списка обсуждений. */
export function useDiscussionFilters(filters: string) {
  const [initialFilters] = useState(() => new URLSearchParams(filters));

  const [surface, setSurface] = useState(
    initialFilters.get("site") ||
      z.uuid().safeParse(initialFilters.get("review")).success
      ? "site"
      : (z
          .enum(["app", "storybook", "site"])
          .safeParse(initialFilters.get("source")).data ?? ""),
  );
  const [siteId, setSiteId] = useState(
    z.uuid().safeParse(initialFilters.get("site")).data ?? "",
  );
  const [reviewId, setReviewId] = useState(
    z.uuid().safeParse(initialFilters.get("review")).data ?? "",
  );
  const [status, setStatus] = useState<string>(
    () =>
      z
        .enum(["open", "fixed", "confirmed"])
        .safeParse(initialFilters.get("status")).data ?? "",
  );
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState("");
  const [assignee, setAssignee] = useState(
    z
      .union([z.uuid(), z.literal("me"), z.literal("unassigned")])
      .safeParse(initialFilters.get("assignee")).data ?? "",
  );
  const [archived, setArchived] = useState(false);
  return {
    initialFilters,
    surface,
    setSurface,
    siteId,
    setSiteId,
    reviewId,
    setReviewId,
    status,
    setStatus,
    expanded,
    setExpanded,
    search,
    setSearch,
    assignee,
    setAssignee,
    archived,
    setArchived,
  };
}
