import { maxDurationDays, defaultDurationDays } from "./site-limits";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod/mini";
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
  | {
      kind: "share" | "duration" | "move-site" | "owner" | "unpublish";
      site: Site;
    };
const titles = {
  publish: "Опубликовать сайт",
  duration: "Изменить срок публикации",
  share: "Открыть публичный доступ",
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
      <p className="busy" role="status">
        Загружаем участников…
      </p>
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

/** Сохраняет нативный выбор файла и отображает имя архива на русском. */
function ArchiveField({ maxArchiveMiB }: { maxArchiveMiB: number }) {
  const [name, setName] = useState("");
  return (
    <label>
      ZIP со сборкой
      <span className="archive-field">
        <span aria-hidden="true">Выбрать ZIP</span>
        <span aria-live="polite" title={name}>
          {name || "Файл не выбран"}
        </span>
        <input
          name="file"
          aria-label="ZIP со сборкой"
          aria-describedby="archive-hint"
          type="file"
          accept=".zip,application/zip"
          required
          onChange={(event) => setName(event.target.files?.[0]?.name ?? "")}
        />
      </span>
      <span id="archive-hint" className="muted small">
        До {maxArchiveMiB} МиБ. В корне нужен index.html. Для обложки добавьте
        рядом notemora-cover.png, .webp, .jpg или .jpeg.
      </span>
    </label>
  );
}

function DurationField({ site }: { site?: Site }) {
  const [permanent, setPermanent] = useState(site?.expiresAt === null);
  return (
    <div className="duration-field">
      {site && (
        <p>
          <span className="duration-name" title={site.name}>
            {site.name}
          </span>
          {site.expiresAt
            ? "До " + new Date(site.expiresAt).toLocaleString("ru-RU")
            : "Сейчас бессрочно"}
        </p>
      )}
      <label className="inline-actions">
        <input
          type="checkbox"
          checked={permanent}
          onChange={(event) => setPermanent(event.target.checked)}
        />{" "}
        Бессрочно
      </label>
      {permanent ? (
        <input type="hidden" name="durationDays" value="0" />
      ) : (
        <label>
          Срок публикации в днях
          <input
            type="number"
            name="durationDays"
            required
            min={1}
            max={maxDurationDays}
            defaultValue={site?.durationDays || defaultDurationDays}
          />
        </label>
      )}
      <p className="muted small">
        {permanent
          ? "До снятия с публикации."
          : `От 1 до ${maxDurationDays} дней. Новая версия запускает срок заново.`}{" "}
        Сроки прошлых версий и комментариев сохраняются.
      </p>
    </div>
  );
}

export function CatalogDialog({
  maxArchiveMiB,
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
  maxArchiveMiB: number;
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
  const title =
    task.kind === "share" && task.site.publicUrl
      ? "Отключить публичную ссылку"
      : existing
        ? "Обновить сайт"
        : titles[task.kind];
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
          {task.kind === "publish" && (
            <ArchiveField maxArchiveMiB={maxArchiveMiB} />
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
          {(task.kind === "duration" || task.kind === "publish") && (
            <DurationField site={task.site} />
          )}
          {task.kind === "publish" && (
            <label className="check">
              <input
                name="spa"
                type="checkbox"
                defaultChecked={existing?.spa}
              />
              Использовать index.html для маршрутов SPA
            </label>
          )}
          {task.kind === "remove-folder" && (
            <p>
              Сайты и подпапки из «{task.folder.name}» переместятся{" "}
              {task.folder.parentId ? "на уровень выше" : "в корень проекта"}.
              Ссылки на сайты сохранятся.
            </p>
          )}
          {task.kind === "share" && (
            <p>
              {task.site.publicUrl
                ? "Ссылка перестанет работать. При включении вы получите новую."
                : "По ссылке любой сможет без входа открыть и скачать текущую и будущие версии сайта «" +
                  task.site.name +
                  "». Обсуждения останутся приватными."}
            </p>
          )}
          {existing?.publicUrl && (
            <Notice>
              Эту версию сразу увидят все, у кого есть публичная ссылка.
            </Notice>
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
            <button
              aria-busy={busy}
              className={(destructive ? "danger" : "primary") + " full"}
            >
              {busy
                ? "Сохраняем…"
                : task.kind === "publish"
                  ? existing
                    ? "Обновить версию"
                    : "Опубликовать"
                  : task.kind === "share" ||
                      task.kind === "unpublish" ||
                      task.kind === "remove-folder"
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
