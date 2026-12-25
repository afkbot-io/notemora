import { useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod/mini";
import { canManageProject, message, projectSchema, request } from "./api";
import type { Project } from "./api";
import { Empty, Modal, Notice } from "./ui";
import { ProjectQuotas } from "./ProjectQuotas";
import { ProjectGroups } from "./ProjectGroups";

type Task = "create" | "edit" | "remove";

export function Projects({
  project,
  owner,
  reload,
  selectProject,
  onRemoved,
  creating,
  finishCreate,
  openGroups,
}: {
  project?: Project;
  owner: boolean;
  reload: () => Promise<void>;
  onRemoved: () => void;
  selectProject: (id: string) => void;
  creating: boolean;
  finishCreate: () => void;
  openGroups: () => void;
}) {
  const [task, setTask] = useState<Task | undefined>(
    owner && creating ? "create" : undefined,
  );
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const canEdit = project && canManageProject(project.role);
  function open(next: Task) {
    setError("");
    setFeedback("");
    setTask(next);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !task || (task !== "create" && !project)) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      if (task === "remove") {
        await request("/projects/" + project?.id, z.undefined(), {
          method: "DELETE",
        });
      } else {
        const updated = await request(
          task === "create" ? "/projects" : "/projects/" + project?.id,
          projectSchema,
          {
            method: task === "create" ? "POST" : "PUT",
            body: {
              name: data.get("name"),
              origins: String(data.get("origins") ?? "")
                .split(/\s+/)
                .filter(Boolean),
            },
          },
        );
        if (task === "create") {
          await reload();
          selectProject(updated.id);
        }
      }
      setTask(undefined);
      setFeedback(task === "remove" ? "Проект удалён." : "Проект сохранён.");
      if (task === "remove") onRemoved();
      if (task === "edit") await reload();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {feedback && (
        <p className="workspace-feedback" role="status">
          {feedback}
        </p>
      )}
      {error && !task && <Notice>{error}</Notice>}
      {project ? (
        <div className="project-settings">
          <article className="workspace-card">
            <div className="workspace-card-heading">
              <h2 title={project.name}>{project.name}</h2>
              <div className="inline-actions">
                {canEdit && (
                  <button onClick={() => open("edit")}>Настроить</button>
                )}
              </div>
            </div>
            <h3>Домены виджета</h3>
            {project.origins.length ? (
              <ul className="project-origins">
                {project.origins.map((origin) => (
                  <li key={origin}>{origin}</li>
                ))}
              </ul>
            ) : (
              <p className="muted">Домены ещё не добавлены.</p>
            )}
            {canEdit && (
              <details className="widget-install">
                <summary>Подключить виджет</summary>
                <pre>
                  {'<script type="module">\n' +
                    '  import { initReview } from "' +
                    location.origin +
                    '/sdk/review.js";\n' +
                    '  initReview({ serviceUrl: "' +
                    location.origin +
                    '",\n' +
                    '    projectId: "' +
                    project.id +
                    '", surface: "app" });\n</script>'}
                </pre>
              </details>
            )}
          </article>
          {project.role === "owner" && (
            <ProjectQuotas key={project.id} project={project} reload={reload} />
          )}
          {project.role === "owner" && (
            <ProjectGroups project={project} openGroups={openGroups} />
          )}
          {project.role === "owner" && (
            <section className="workspace-card project-danger">
              <h2>Удаление проекта</h2>
              <button className="danger" onClick={() => open("remove")}>
                Удалить проект
              </button>
            </section>
          )}
        </div>
      ) : (
        <Empty title="Нет проектов" />
      )}
      {task && (
        <Modal
          title={
            task === "create"
              ? "Новый проект"
              : task === "edit"
                ? "Настройки проекта"
                : "Удалить проект"
          }
          close={() => {
            if (!busy) {
              if (task === "create") finishCreate();
              setTask(undefined);
              setError("");
            }
          }}
        >
          <form onSubmit={submit}>
            {task === "remove" ? (
              <p>
                Сайты и обсуждения проекта «{project?.name}» будут удалены.
                Подключённые группы останутся в разделе «Группы».
              </p>
            ) : (
              <>
                <label>
                  Название
                  <input
                    name="name"
                    required
                    maxLength={160}
                    autoFocus
                    defaultValue={task === "edit" ? project?.name : ""}
                  />
                </label>
                <label>
                  Разрешённые домены
                  <textarea
                    name="origins"
                    rows={3}
                    defaultValue={
                      task === "edit" ? project?.origins.join("\n") : ""
                    }
                    placeholder="https://example.com"
                  />
                </label>
                <p className="muted small">
                  По одному адресу на строку. Нужен только домен с протоколом.
                </p>
              </>
            )}
            {error && <Notice>{error}</Notice>}
            <button
              className={task === "remove" ? "danger full" : "primary full"}
              aria-busy={busy}
              disabled={busy}
            >
              {task === "remove" ? "Удалить проект" : "Сохранить проект"}
            </button>
          </form>
        </Modal>
      )}
    </>
  );
}
