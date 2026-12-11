import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import {
  canManageProject,
  message,
  projectMemberSchema,
  projectRoleLabels,
  projectRoleOptions,
  projectSchema,
  request,
} from "./api";
import type { Project, ProjectRole } from "./api";
import { Empty, Modal, Notice } from "./ui";
import { ParticipantGroups } from "./ParticipantGroups";

const projectMembersSchema = z.array(projectMemberSchema);

export function ProjectRoleSelect({
  name = "role",
  role = "member",
}: {
  name?: string;
  role?: ProjectRole;
}) {
  return (
    <label>
      Роль в проекте
      <select name={name} defaultValue={role === "moderator" ? "member" : role}>
        {projectRoleOptions.map((option) => (
          <option value={option} key={option}>
            {projectRoleLabels[option]}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Projects({
  projects,
  owner,
  userId,
  reload,
  openSites,
}: {
  projects: Project[];
  owner: boolean;
  userId: string;
  reload: () => Promise<void>;
  openSites: (projectId: string) => void;
}) {
  const [editing, setEditing] = useState<Project | "new" | null>(null);
  const [members, setMembers] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState<Project | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await request(
        editing === "new" ? "/projects" : "/projects/" + editing?.id,
        projectSchema,
        {
          method: editing === "new" ? "POST" : "PUT",
          body: {
            name: form.get("name"),
            origins: String(form.get("origins")).split(/\s+/).filter(Boolean),
          },
        },
      );
      await reload();
      setEditing(null);
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  async function removeProject() {
    if (!deleting || busy) return;
    setBusy(true);
    setError("");
    try {
      await request(`/projects/${deleting.id}`, z.undefined(), {
        method: "DELETE",
      });
      setDeleting(null);
      await reload();
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="section-toolbar">
        {owner && (
          <button
            className="primary"
            onClick={() => {
              setError("");
              setEditing("new");
            }}
          >
            Создать проект
          </button>
        )}
      </div>
      {projects.length ? (
        <div className="project-grid">
          {projects.map((project) => (
            <article className="project-card" key={project.id}>
              <h2>{project.name}</h2>
              <p className="badge">{projectRoleLabels[project.role]}</p>
              {project.origins.length ? (
                <ul className="muted">
                  {project.origins.map((origin) => (
                    <li key={origin}>{origin}</li>
                  ))}
                </ul>
              ) : (
                <p className="muted">Нет внешних интеграций</p>
              )}
              {canManageProject(project.role) && (
                <details>
                  <summary>Подключить виджет</summary>
                  <p>Project ID</p>
                  <code className="break-all">{project.id}</code>
                  <p>Адрес сервиса</p>
                  <code>{location.origin}</code>
                </details>
              )}
              <div className="card-actions">
                <button onClick={() => openSites(project.id)}>Сайты</button>
                {canManageProject(project.role) && (
                  <button onClick={() => setMembers(project)}>Участники</button>
                )}
                {canManageProject(project.role) && (
                  <button
                    onClick={() => {
                      setError("");
                      setEditing(project);
                    }}
                  >
                    Настроить
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <Empty title="Нет проектов" />
      )}
      {editing && (
        <Modal
          title={editing === "new" ? "Новый проект" : "Настройки проекта"}
          close={() => {
            if (!busy) setEditing(null);
          }}
        >
          <form onSubmit={submit}>
            <label>
              Название
              <input
                name="name"
                required
                maxLength={160}
                defaultValue={editing === "new" ? "" : editing.name}
                autoFocus
              />
            </label>
            <label>
              Внешние сайты с виджетом
              <textarea
                name="origins"
                rows={4}
                placeholder={
                  "https://web.example.com\nhttps://storybook.example.com"
                }
                defaultValue={
                  editing === "new" ? "" : editing.origins.join("\n")
                }
              />
            </label>
            <p className="muted small">По одному адресу на строку, без пути.</p>
            {error && <Notice>{error}</Notice>}
            <button className="primary full" disabled={busy}>
              Сохранить
            </button>
          </form>
          {editing !== "new" && editing.role === "owner" && (
            <div className="project-delete">
              <button
                type="button"
                className="danger"
                disabled={busy}
                onClick={() => {
                  setError("");
                  setDeleting(editing);
                  setEditing(null);
                }}
              >
                Удалить проект
              </button>
            </div>
          )}
        </Modal>
      )}
      {deleting && (
        <Modal
          title="Удалить проект"
          close={() => {
            if (!busy) setDeleting(null);
          }}
        >
          <p>Проект «{deleting.name}», его сайты и обсуждения будут удалены.</p>
          {error && <Notice>{error}</Notice>}
          <div className="card-actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => setDeleting(null)}
              autoFocus
            >
              Отмена
            </button>
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() => void removeProject()}
            >
              {busy ? "Удаляем…" : "Удалить проект"}
            </button>
          </div>
        </Modal>
      )}
      {members && (
        <Members
          project={members}
          userId={userId}
          close={() => setMembers(null)}
        />
      )}
    </>
  );
}

export function Members({
  project,
  userId,
  close,
}: {
  project: Project;
  userId: string;
  close: () => void;
}) {
  const [rows, setRows] = useState<z.infer<typeof projectMembersSchema>>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState("");
  const [editing, setEditing] = useState("");
  const [showGroups, setShowGroups] = useState(false);
  async function remove(id: string) {
    setBusy(true);
    setError("");
    try {
      await request(`/projects/${project.id}/members/${id}`, z.undefined(), {
        method: "DELETE",
      });
      setRemoving("");
      await reload();
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  const reload = useCallback(
    async () =>
      setRows(
        await request(`/projects/${project.id}/members`, projectMembersSchema),
      ),
    [project.id],
  );
  useEffect(() => {
    void reload().catch((error) => setError(message(error)));
  }, [reload]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const data = new FormData(event.currentTarget);
    try {
      await request(`/projects/${project.id}/members`, projectMemberSchema, {
        method: "POST",
        body: { email: data.get("email"), role: data.get("role") },
      });
      await reload();
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  async function saveRole(event: FormEvent<HTMLFormElement>, memberId: string) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const updated = await request(
        `/projects/${project.id}/members/${memberId}`,
        projectMemberSchema,
        { method: "PATCH", body: { role: data.get("role") } },
      );
      setRows((current) =>
        current.map((row) => (row.id === updated.id ? updated : row)),
      );
      setEditing("");
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={"Участники · " + project.name} close={close}>
      {project.role === "owner" && (
        <div
          className="inline-actions participant-tabs"
          role="group"
          aria-label="Доступ к проекту"
        >
          <button
            type="button"
            className={!showGroups ? "primary" : undefined}
            aria-pressed={!showGroups}
            onClick={() => setShowGroups(false)}
          >
            Участники
          </button>
          <button
            type="button"
            className={showGroups ? "primary" : undefined}
            aria-pressed={showGroups}
            onClick={() => setShowGroups(true)}
          >
            Группы
          </button>
        </div>
      )}
      {showGroups ? (
        <ParticipantGroups
          key={project.id}
          projectId={project.id}
          onAccessChange={() => {
            void reload().catch((error) => setError(message(error)));
          }}
        />
      ) : (
        <>
          {rows.map((row) => (
            <div className="person-row" key={row.id}>
              <div>
                <strong>{row.name}</strong>
                <span className="muted">{row.email}</span>
              </div>
              <span className="badge">
                {
                  projectRoleLabels[
                    row.owner ? "owner" : (row.effectiveRole ?? row.role)
                  ]
                }
              </span>
              {row.direct === false && (
                <small className="muted">Через группу</small>
              )}
              {row.direct !== false &&
                row.effectiveRole &&
                row.effectiveRole !== row.role && (
                  <small className="muted">
                    Напрямую · {projectRoleLabels[row.role]}
                  </small>
                )}
              {project.role === "owner" &&
                row.id !== userId &&
                !row.owner &&
                row.direct !== false && (
                  <div className="inline-actions">
                    {removing === row.id ? (
                      <>
                        <button
                          disabled={busy}
                          className="danger"
                          onClick={() => void remove(row.id)}
                        >
                          Удалить из проекта
                        </button>
                        <button disabled={busy} onClick={() => setRemoving("")}>
                          Отмена
                        </button>
                      </>
                    ) : editing === row.id ? (
                      <form onSubmit={(event) => void saveRole(event, row.id)}>
                        <ProjectRoleSelect role={row.role} />
                        <div className="inline-actions">
                          <button disabled={busy} className="primary">
                            Сохранить роль
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setEditing("")}
                          >
                            Отмена
                          </button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <button
                          disabled={busy}
                          onClick={() => {
                            setError("");
                            setRemoving("");
                            setEditing(row.id);
                          }}
                        >
                          Сменить роль
                        </button>
                        <button
                          disabled={busy}
                          onClick={() => {
                            setEditing("");
                            setRemoving(row.id);
                          }}
                        >
                          Удалить
                        </button>
                      </>
                    )}
                  </div>
                )}
            </div>
          ))}
          {project.role === "owner" && (
            <form className="form-divider" onSubmit={submit}>
              <label>
                Email участника
                <input name="email" type="email" required />
              </label>
              <ProjectRoleSelect />
              <button disabled={busy} className="primary full">
                Сохранить участника
              </button>
            </form>
          )}
          {error && <Notice>{error}</Notice>}
        </>
      )}
    </Modal>
  );
}
