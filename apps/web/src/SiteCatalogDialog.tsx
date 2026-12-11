import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import { message, projectMemberSchema, request } from "./api";
import type { Site, SiteFolder, SiteOwner } from "./api";
import { folderTrail } from "./SiteFolderTree";
import type { SiteLocation } from "./SiteFolderTree";
import { Modal, Notice } from "./ui";

export type CatalogTask =
  | { kind: "publish"; site?: Site }
  | { kind: "new-folder" }
  | {
      kind: "rename-folder" | "move-folder" | "remove-folder";
      folder: SiteFolder;
    }
  | { kind: "move-site" | "owner" | "unpublish"; site: Site };
const titles = {
  publish: "Опубликовать сайт",
  "new-folder": "Новая папка",
  "rename-folder": "Переименовать папку",
  "move-folder": "Переместить папку",
  "remove-folder": "Удалить папку",
  "move-site": "Переместить сайт",
  owner: "Назначить владельца",
  unpublish: "Снять сайт с публикации",
};

function FolderField({
  folders,
  value,
  label = "Папка",
  exclude,
}: {
  folders: ReadonlyMap<string, SiteFolder>;
  value: SiteLocation;
  label?: string;
  exclude?: string;
}) {
  const options = [...folders.values()]
    .flatMap((folder) => {
      const trail = folderTrail(folder.id, folders);
      return trail.some((part) => part.id === exclude)
        ? []
        : [
            {
              id: folder.id,
              name: trail.map((part) => part.name).join(" / "),
            },
          ];
    })
    .sort((a, b) => a.name.localeCompare(b.name, "ru"));
  return (
    <label>
      {label}
      <select name="folder" defaultValue={value ?? ""}>
        <option value="">Без папки</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function OwnerField({
  projectId,
  current,
  user,
}: {
  projectId: string;
  current: SiteOwner | null;
  user: SiteOwner;
}) {
  const [members, setMembers] = useState<SiteOwner[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void request(
      `/projects/${projectId}/members`,
      z.array(projectMemberSchema),
      { signal: controller.signal },
    )
      .then((people) => {
        if (!controller.signal.aborted)
          setMembers(people.filter((person) => person.active));
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(message(failure));
      });
    return () => controller.abort();
  }, [projectId]);
  const options = new Map((members ?? []).map((member) => [member.id, member]));
  options.set(user.id, user);
  const unavailable = current && !options.has(current.id);
  if (!members)
    return error ? (
      <Notice>{error}</Notice>
    ) : (
      <p role="status">Загружаем участников…</p>
    );
  return (
    <>
      <label>
        Владелец
        <select name="owner" defaultValue={current?.id ?? ""} autoFocus>
          <option value="">Без владельца</option>
          {unavailable && (
            <option value={current.id}>
              {current.name} · нет доступа к проекту
            </option>
          )}
          {[...options.values()]
            .sort((a, b) => a.name.localeCompare(b.name, "ru"))
            .map((member) => (
              <option key={member.id} value={member.id}>
                {member.name}
              </option>
            ))}
        </select>
      </label>
      <button className="primary full">Сохранить</button>
    </>
  );
}

export function CatalogDialog({
  task,
  folders,
  parent,
  projectId,
  user,
  error,
  busy,
  submit,
  close,
}: {
  task: CatalogTask;
  folders: ReadonlyMap<string, SiteFolder>;
  parent: SiteLocation;
  projectId: string;
  user: SiteOwner;
  error: string;
  busy: boolean;
  submit: (event: FormEvent<HTMLFormElement>) => void;
  close: () => void;
}) {
  const destructive =
    task.kind === "remove-folder" || task.kind === "unpublish";
  const existing = task.kind === "publish" ? task.site : undefined;
  const title = existing ? "Обновить сайт" : titles[task.kind];
  return (
    <Modal title={title} close={close}>
      <form onSubmit={submit}>
        <fieldset className="site-form" disabled={busy}>
          {(task.kind === "publish" ||
            task.kind === "new-folder" ||
            task.kind === "rename-folder") && (
            <label>
              Название
              <input
                name="name"
                required
                maxLength={160}
                autoFocus
                defaultValue={
                  task.kind === "rename-folder"
                    ? task.folder.name
                    : existing?.name
                }
              />
            </label>
          )}
          {(task.kind === "new-folder" ||
            (task.kind === "publish" && !existing)) && (
            <FolderField
              folders={folders}
              value={parent}
              label={
                task.kind === "new-folder" ? "Родительская папка" : "Папка"
              }
            />
          )}
          {task.kind === "move-folder" && (
            <FolderField
              folders={folders}
              value={task.folder.parentId}
              exclude={task.folder.id}
              label="Куда переместить"
            />
          )}
          {task.kind === "move-site" && (
            <FolderField
              folders={folders}
              value={task.site.folderId}
              label="Куда переместить"
            />
          )}
          {task.kind === "publish" && (
            <>
              <label>
                ZIP со сборкой
                <input
                  name="file"
                  type="file"
                  accept=".zip,application/zip"
                  required
                />
              </label>
              <p className="muted small">
                До 8 МиБ. Файл index.html должен лежать в корне архива.
              </p>
              <label className="check">
                <input
                  name="spa"
                  type="checkbox"
                  defaultChecked={existing?.spa}
                />
                Использовать index.html для маршрутов SPA
              </label>
            </>
          )}
          {task.kind === "remove-folder" && (
            <p>
              Сайты и подпапки из «{task.folder.name}» переместятся{" "}
              {task.folder.parentId ? "на уровень выше" : "в корень проекта"}.
              Ссылки на сайты сохранятся.
            </p>
          )}
          {task.kind === "unpublish" && (
            <p>
              Ссылка на «{task.site.name}» закроется. Комментарии останутся в
              истории до истечения их срока.
            </p>
          )}
          {error && <Notice>{error}</Notice>}
          {task.kind === "owner" ? (
            <OwnerField
              projectId={projectId}
              current={task.site.owner}
              user={user}
            />
          ) : (
            <button className={(destructive ? "danger" : "primary") + " full"}>
              {busy
                ? "Сохраняем…"
                : task.kind === "publish"
                  ? existing
                    ? "Обновить версию"
                    : "Опубликовать"
                  : task.kind === "unpublish" || task.kind === "remove-folder"
                    ? title
                    : task.kind === "move-folder" || task.kind === "move-site"
                      ? "Переместить"
                      : task.kind === "new-folder"
                        ? "Создать папку"
                        : "Сохранить"}
            </button>
          )}
        </fieldset>
      </form>
    </Modal>
  );
}
