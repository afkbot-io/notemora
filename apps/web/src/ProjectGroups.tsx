import { useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod/mini";
import { groupsSchema, message, projectRoleLabels, request } from "./api";
import type { ParticipantGroup, Project } from "./api";
import { RoleSelect } from "./roles";
import { Modal, Notice } from "./ui";
import { useCollection } from "./useCollection";

type Task =
  { mode: "attach" } | { mode: "role" | "remove"; group: ParticipantGroup };

export function ProjectGroups({
  project,
  openGroups,
}: {
  project: Project;
  openGroups: () => void;
}) {
  const base = `/projects/${project.id}/groups`;
  const catalog = useCollection(base, groupsSchema);
  const attached = catalog.data?.filter((group) => group.role);
  const choices = catalog.data?.filter((group) => !group.role);
  const [task, setTask] = useState<Task>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");

  function open(next: Task) {
    setTask(next);
    setError("");
    setFeedback("");
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!task || busy) return;
    const data = new FormData(event.currentTarget);
    const id = task.mode === "attach" ? data.get("group") : task.group.id;
    setBusy(true);
    setError("");
    try {
      const path = base + "/" + id;
      if (task.mode === "remove") {
        await request(path, z.undefined(), { method: "DELETE" });
      } else {
        await request(path, z.object({ ok: z.boolean() }), {
          method: "PUT",
          body: { role: data.get("role") },
        });
      }
      setTask(undefined);
      setFeedback(
        task.mode === "attach"
          ? "Группа подключена."
          : task.mode === "role"
            ? "Доступ группы обновлён."
            : "Группа отключена от проекта.",
      );
      catalog.reload();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }
  const title =
    task?.mode === "attach"
      ? "Подключить группу"
      : task?.mode === "role"
        ? "Изменить доступ группы"
        : "Отключить группу";
  return (
    <section className="workspace-card">
      <div className="workspace-card-heading">
        <h2>Группы проекта</h2>
        <div className="inline-actions">
          <button onClick={openGroups}>Управление группами</button>
          {choices && choices.length > 0 && (
            <button
              className="primary"
              onClick={() => open({ mode: "attach" })}
            >
              Подключить группу
            </button>
          )}
        </div>
      </div>
      {catalog.error && (
        <>
          <Notice>{catalog.error}</Notice>
          <button onClick={catalog.reload}>Повторить</button>
        </>
      )}
      {!catalog.data && !catalog.error && (
        <p className="busy" role="status">
          Загружаем группы…
        </p>
      )}
      {feedback && (
        <p className="workspace-feedback" role="status">
          {feedback}
        </p>
      )}
      {attached?.length === 0 && (
        <p className="muted">К проекту ещё не подключены группы.</p>
      )}
      {attached && attached.length > 0 && (
        <ul className="workspace-list workspace-list-compact">
          {attached.map((group) => (
            <li className="workspace-list-row" key={group.id}>
              <strong>{group.name}</strong>
              <div className="workspace-member-role">
                <span className="badge">
                  {projectRoleLabels[group.role ?? "guest"]}
                </span>
              </div>
              <div className="inline-actions">
                <button onClick={() => open({ mode: "role", group })}>
                  Изменить роль
                </button>
                <button onClick={() => open({ mode: "remove", group })}>
                  Отключить
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {task && (
        <Modal
          title={title}
          close={() => {
            if (!busy) setTask(undefined);
          }}
        >
          <form onSubmit={submit}>
            {task.mode === "attach" ? (
              <label>
                Группа
                <select name="group" defaultValue="" required>
                  <option value="" disabled>
                    Выберите группу
                  </option>
                  {choices?.map((group) => (
                    <option value={group.id} key={group.id}>
                      {group.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p>{task.group.name}</p>
            )}
            {task.mode === "remove" ? (
              <p>
                Доступ через группу будет отозван только в проекте «
                {project.name}».
              </p>
            ) : (
              <>
                <RoleSelect
                  label="Максимальная роль в проекте"
                  group
                  role={
                    task.mode === "role"
                      ? (task.group.role ?? "guest")
                      : "guest"
                  }
                />
                <p className="muted small">
                  Участник получит меньшую из двух ролей: свою в группе или
                  выбранную для проекта.
                </p>
              </>
            )}
            {error && <Notice>{error}</Notice>}
            <button
              aria-busy={busy}
              disabled={busy}
              className={
                task.mode === "remove" ? "danger full" : "primary full"
              }
            >
              {task.mode === "role" ? "Сохранить доступ" : title}
            </button>
          </form>
        </Modal>
      )}
    </section>
  );
}
