import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import { date, message, request, siteSchema } from "./api";
import type { Project, Site } from "./api";
import { CopyButton, Empty, Modal, Notice } from "./ui";

type Editor = { projectId: string; site?: Site; forMcp?: boolean };
const maxArchive = 8 * 1024 * 1024;
const pathFor = (id: string) => `/v1/projects/${id}/sites`;
const stagedUploadSchema = z.object({
  id: z.string(),
  expiresAt: z.string(),
});

export function Sites({
  projects,
  initialProject,
  discuss,
}: {
  projects: Project[];
  initialProject: string;
  discuss: (site: Site) => void;
}) {
  const [picked, setPicked] = useState(initialProject);
  const [loaded, setLoaded] = useState<{ projectId: string; sites: Site[] }>();
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Editor>();
  const [upload, setUpload] = useState<z.infer<typeof stagedUploadSchema>>();
  const [removing, setRemoving] = useState<Site>();
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const project = projects.find((item) => item.id === picked) ?? projects[0];
  const projectId = project?.id ?? "";
  const rows = loaded?.projectId === projectId ? loaded.sites : undefined;
  const query = search.trim().toLocaleLowerCase();
  const filtered = rows?.filter((site) =>
    site.name.toLocaleLowerCase().includes(query),
  );

  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    void request(pathFor(projectId), z.array(siteSchema), {
      signal: controller.signal,
    })
      .then((sites) => {
        if (!controller.signal.aborted) setLoaded({ projectId, sites });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(message(error));
      });
    return () => controller.abort();
  }, [projectId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    const data = new FormData(event.currentTarget);
    const file = data.get("file");
    if (
      !(file instanceof File) ||
      !file.name.toLowerCase().endsWith(".zip") ||
      !file.size
    ) {
      setError("Выберите непустой ZIP-архив готового сайта.");
      return;
    }
    if (file.size > maxArchive) {
      setError("Архив должен быть не больше 8 МиБ.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (editing.forMcp) {
        const result = await request(
          `/v1/projects/${editing.projectId}/site-uploads`,
          stagedUploadSchema,
          { method: "POST", body: data },
        );
        setEditing(undefined);
        setUpload(result);
        return;
      }
      data.set("spa", data.has("spa") ? "true" : "false");
      const base = pathFor(editing.projectId);
      const site = await request(
        editing.site ? `${base}/${editing.site.id}` : base,
        siteSchema,
        {
          method: editing.site ? "PUT" : "POST",
          body: data,
        },
      );
      setLoaded({
        projectId: editing.projectId,
        sites: [site, ...(rows ?? []).filter((row) => row.id !== site.id)],
      });
      setEditing(undefined);
      setSearch("");
      setFeedback(
        editing.site
          ? "Версия обновлена. Ссылка сохранена."
          : "Сайт опубликован.",
      );
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }

  async function unpublish() {
    if (!removing) return;
    setBusy(true);
    setError("");
    try {
      await request(
        `${pathFor(removing.projectId)}/${removing.id}`,
        z.undefined(),
        {
          method: "DELETE",
        },
      );
      setLoaded({
        projectId: removing.projectId,
        sites: (rows ?? []).filter((site) => site.id !== removing.id),
      });
      setRemoving(undefined);
      setFeedback("Ссылка закрыта.");
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }

  if (!project) return <Empty title="Нет проектов" />;

  return (
    <>
      <div className="sites-toolbar">
        <label>
          Проект
          <select
            value={projectId}
            onChange={(event) => {
              setPicked(event.target.value);
              setFeedback("");
              setError("");
            }}
          >
            {projects.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Поиск по названию
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        {project.role === "owner" && (
          <div className="setup-actions">
            <button
              className="primary"
              disabled={!rows}
              onClick={() => {
                setError("");
                setEditing({ projectId });
              }}
            >
              Опубликовать ZIP
            </button>
            <button
              onClick={() => {
                setError("");
                setEditing({ projectId, forMcp: true });
              }}
            >
              Загрузить ZIP для MCP
            </button>
          </div>
        )}
      </div>
      <p className="sites-hint muted">
        Участники проекта могут открыть сайт в течение 30 дней с публикации.
      </p>
      {feedback && (
        <p className="site-feedback" role="status">
          {feedback}
        </p>
      )}
      {error && !editing && !removing && <Notice>{error}</Notice>}
      {filtered?.length ? (
        <ul className="sites-list" aria-label="Опубликованные сайты">
          {filtered.map((site) => (
            <li className="site-row" key={site.id}>
              <div className="site-identity">
                {site.url ? (
                  <a
                    className="site-name"
                    href={site.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {site.name}
                  </a>
                ) : (
                  <strong>{site.name}</strong>
                )}
                <span className="muted small">Версия {site.version}</span>
              </div>
              <div className="site-deadline">
                <span className="muted small">Доступ до</span>
                <time dateTime={site.expiresAt}>{date(site.expiresAt)}</time>
              </div>
              <div className="site-actions">
                {site.url && (
                  <button
                    onClick={() => {
                      if (!site.url) return;
                      void navigator.clipboard
                        .writeText(site.url)
                        .then(() => setFeedback("Ссылка скопирована."))
                        .catch((error) => setError(message(error)));
                    }}
                  >
                    Копировать ссылку
                  </button>
                )}
                <button onClick={() => discuss(site)}>Обсуждения</button>
                {project.role === "owner" && (
                  <>
                    <button
                      onClick={() => {
                        setError("");
                        setEditing({ projectId, site });
                      }}
                    >
                      Обновить
                    </button>
                    <button
                      onClick={() => {
                        setError("");
                        setRemoving(site);
                      }}
                    >
                      Снять с публикации
                    </button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        !error && (
          <Empty
            title={
              !rows
                ? "Загружаем сайты…"
                : query
                  ? "Сайты не найдены"
                  : "Нет опубликованных сайтов"
            }
          />
        )
      )}
      {editing && (
        <Modal
          title={
            editing.forMcp
              ? "Загрузить ZIP для MCP"
              : editing.site
                ? "Обновить сайт"
                : "Опубликовать сайт"
          }
          close={() => {
            if (!busy) {
              setEditing(undefined);
              setError("");
            }
          }}
        >
          <form onSubmit={submit}>
            {!editing.forMcp && (
              <label>
                Название
                <input
                  name="name"
                  required
                  maxLength={160}
                  autoFocus
                  defaultValue={editing.site?.name}
                />
              </label>
            )}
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
            {!editing.forMcp && (
              <label className="check">
                <input
                  name="spa"
                  type="checkbox"
                  defaultChecked={editing.site?.spa}
                />
                Использовать index.html для маршрутов SPA
              </label>
            )}
            {error && <Notice>{error}</Notice>}
            <button className="primary full" disabled={busy}>
              {busy
                ? "Загружаем…"
                : editing.forMcp
                  ? "Загрузить ZIP"
                  : editing.site
                    ? "Обновить версию"
                    : "Опубликовать"}
            </button>
          </form>
        </Modal>
      )}
      {upload && (
        <Modal
          title="ZIP готов к публикации"
          close={() => setUpload(undefined)}
        >
          <p>
            Передайте агенту ID загрузки и название сайта. Загрузка действует до{" "}
            {date(upload.expiresAt)}.
          </p>
          <p>
            <code className="break-all">{upload.id}</code>
          </p>
          <CopyButton value={upload.id}>Копировать ID загрузки</CopyButton>
        </Modal>
      )}
      {removing && (
        <Modal
          title="Снять сайт с публикации"
          close={() => {
            if (!busy) {
              setRemoving(undefined);
              setError("");
            }
          }}
        >
          <p>
            Ссылка на «{removing.name}» закроется. Комментарии останутся в
            истории до истечения их срока.
          </p>
          {error && <Notice>{error}</Notice>}
          <button
            className="danger full"
            disabled={busy}
            onClick={() => void unpublish()}
          >
            Снять с публикации
          </button>
        </Modal>
      )}
    </>
  );
}
