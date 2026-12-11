import { z } from "zod";

export const userSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  active: z.boolean(),
  owner: z.boolean(),
  state: z.enum(["active", "invited", "disabled"]),
});
export const meSchema = z.object({ user: userSchema, csrfToken: z.string() });
export const projectRoleSchema = z.enum([
  "guest",
  "member",
  "moderator",
  "owner",
]);
export type ProjectRole = z.infer<typeof projectRoleSchema>;
export const projectRoleLabels: Record<ProjectRole, string> = {
  guest: "Гость",
  member: "Член команды",
  moderator: "Член команды",
  owner: "Администратор проекта",
};
export const projectRoleOptions = ["guest", "member", "owner"] as const;
export const projectMemberSchema = userSchema.extend({
  role: projectRoleSchema,
  effectiveRole: projectRoleSchema.optional(),
  direct: z.boolean().optional(),
});

export function canManageProject(role: ProjectRole): boolean {
  return role !== "guest";
}

export const projectSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: projectRoleSchema,
  origins: z.array(z.string()),
});
const groupSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.enum(["guest", "member"]).nullable(),
  editable: z.boolean(),
  memberCount: z.number(),
  projectCount: z.number(),
});
export const groupsSchema = z.array(groupSchema);
export type ParticipantGroup = z.infer<typeof groupSchema>;

export const tokenSchema = z.object({
  id: z.string(),
  name: z.string(),
  projectIds: z.array(z.string()),
  projectAccess: z.enum(["selected", "all"]).default("selected"),
  scopes: z.array(z.string()),
  createdAt: z.string(),
  expiresAt: z.string(),
  lastUsedAt: z.string().nullable(),
  revoked: z.boolean(),
});
export const siteFolderSchema = z.object({
  id: z.string(),
  name: z.string(),
  parentId: z.string().nullable(),
});
export type SiteFolder = z.infer<typeof siteFolderSchema>;
const siteOwnerSchema = userSchema.pick({ id: true, name: true });
export type SiteOwner = z.infer<typeof siteOwnerSchema>;
export const siteSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  folderId: z.string().nullable().default(null),
  owner: siteOwnerSchema.nullable().default(null),
  name: z.string(),
  version: z.number(),
  spa: z.boolean(),
  url: z.string().url().nullable(),
  publishedAt: z.string(),
  expiresAt: z.string(),
});
export const attachmentSchema = z.object({
  id: z.string(),
  width: z.number(),
  height: z.number(),
  size: z.number(),
  contentType: z.string(),
  context: z.record(z.string(), z.unknown()),
});
export const siteReviewSchema = z.object({
  id: z.string(),
  name: z.string(),
  siteId: z.string(),
  siteName: z.string(),
  siteUrl: z.string().url().nullable(),
  siteVersion: z.number(),
  startedVersion: z.number(),
  createdAt: z.string(),
  closedAt: z.string().nullable(),
});
export type SiteReview = z.infer<typeof siteReviewSchema>;

export const threadSchema = z.object({
  id: z.string(),
  reviewId: z.string().nullish(),
  reviewClosed: z.boolean().optional(),
  siteVersion: z.number().int().positive().nullish(),
  assignee: z.object({ id: z.string(), name: z.string() }).nullish(),
  context: z.object({
    pageTitle: z.string(),
    pageKey: z.string(),
    surface: z.string(),
    siteId: z.string().optional(),
    siteName: z.string().optional(),
    sitePath: z.string().optional(),
    build: z.string(),
    url: z.string().optional(),
  }),
  anchor: z.object({ label: z.string(), selector: z.string() }),
  comments: z.array(
    z.object({
      id: z.string(),
      body: z.string(),
      parentCommentId: z.string().nullish(),
      status: z.enum(["open", "fixed", "confirmed"]).optional(),
      author: z.object({ name: z.string(), id: z.string() }),
      createdAt: z.string(),
      expiresAt: z.string(),
      canDelete: z.boolean(),
      canSetStatus: z.boolean().optional(),
      captureState: z.string(),
      siteVersion: z.number().nullish(),
      attachments: z.array(attachmentSchema),
    }),
  ),
});
export type Me = z.infer<typeof meSchema>;
export type Project = z.infer<typeof projectSchema>;
export type ProjectMember = z.infer<typeof projectMemberSchema>;
export type Thread = z.infer<typeof threadSchema>;
export type CommentMark = "fixed" | "confirmed";
export type User = z.infer<typeof userSchema>;
export type Token = z.infer<typeof tokenSchema>;
export type Site = z.infer<typeof siteSchema>;

let csrf = "";
export function setCsrf(value: string) {
  csrf = value;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Запросы кабинета используют HttpOnly cookie и отдельный CSRF; результаты проверяются схемой. */
export async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const body = options.body;
  const form = body instanceof FormData;
  const response = await fetch("/api" + path, {
    method: options.method ?? "GET",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal: options.signal,
    headers: {
      Accept: "application/json",
      "X-CSRF-Token": csrf,
      ...(options.body && !form ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? (form ? body : JSON.stringify(body)) : undefined,
  });
  if (!response.ok) {
    const parsed = z
      .object({ detail: z.unknown() })
      .safeParse(await response.json().catch(() => null));
    const detail =
      parsed.success && typeof parsed.data.detail === "string"
        ? parsed.data.detail
        : response.status >= 500
          ? "Сервис временно недоступен"
          : "Сервер отклонил запрос";
    throw new ApiError(response.status, detail);
  }
  return schema.parse(
    response.status === 204 ? undefined : await response.json(),
  );
}

export const message = (error: unknown) =>
  error instanceof Error ? error.message : "Не удалось выполнить действие";
export const date = (value: string) =>
  new Date(value).toLocaleString("ru-RU", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
