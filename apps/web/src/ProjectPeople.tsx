import { useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod/mini";
import {
  message,
  projectMemberSchema,
  projectRoleLabels,
  request,
} from "./api";
import type { Project, ProjectMember, User } from "./api";
import { RoleSelect } from "./roles";
import { Empty, Modal, Notice } from "./ui";
import { useCollection } from "./useCollection";

const rosterSchema = z.array(projectMemberSchema);
type Task =
  { mode: "add" } | { mode: "edit" | "remove"; member: ProjectMember };

export default function ProjectPeople({
  project,
  currentUser,
  inviteLink,
}: {
  project: Project;
  currentUser: User;
  inviteLink?: string;
}) {
  const base = `/projects/${project.id}/members`;
  const roster = useCollection(base, rosterSchema);
  const admin = project.role === "owner";
  const [query, setQuery] = useState("");
  const [task, setTask] = useState<Task>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const people = roster.data?.filter((member) =>
    (member.name + " " + member.email).toLocaleLowerCase().includes(needle),
  );

  function open(next: Task) {
    setError("");
    setFeedback("");
    setTask(next);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!task || busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      if (task.mode === "remove") {
        await request(base + "/" + task.member.id, z.undefined(), {
          method: "DELETE",
        });
      } else {
        const path = task.mode === "add" ? base : base + "/" + task.member.id;
        const role = form.get("role");
        await request(path, projectMemberSchema, {
          method: task.mode === "add" ? "POST" : "PATCH",
          body:
            task.mode === "add" ? { email: form.get("email"), role } : { role },
        });
      }
      roster.reload();
      setTask(undefined);
      setFeedback(
        task.mode === "remove" ? "Прямой доступ отозван." : "Доступ сохранён.",
      );
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="people-directory" aria-label="Участники проекта">
      <div className="workspace-toolbar">
        <h2 title={project.name}>{project.name}</h2>
        {admin && (
          <button className="primary" onClick={() => open({ mode: "add" })}>
            Добавить участника
          </button>
        )}
      </div>
      {roster.data && roster.data.length > 0 && (
        <label className="workspace-search">
          Поиск участников
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Имя или email"
          />
        </label>
      )}
      {feedback && (
        <p className="workspace-feedback" role="status">
          {feedback}
        </p>
      )}
      {roster.error && (
        <>
          <Notice>{roster.error}</Notice>
          <button onClick={roster.reload}>Повторить</button>
        </>
      )}
      {!roster.data && !roster.error && (
        <p className="busy" role="status">
          Загружаем участников…
        </p>
      )}
      {people && !people.length && (
        <Empty
          title={needle ? "Участники не найдены" : "Нет участников проекта"}
        />
      )}
      {people && people.length > 0 && (
        <ul className="workspace-list" aria-label="Состав проекта">
          {people.map((member) => (
            <li className="workspace-list-row" key={member.id}>
              <div className="workspace-identity">
                <strong>{member.name}</strong>
                <span className="muted small">{member.email}</span>
              </div>
              <div className="workspace-member-role">
                <span className="badge">
                  {
                    projectRoleLabels[
                      member.owner
                        ? "owner"
                        : (member.effectiveRole ?? member.role)
                    ]
                  }
                </span>
                {member.direct === false && (
                  <small className="muted">Через группу</small>
                )}
                {member.direct !== false &&
                  member.effectiveRole &&
                  member.effectiveRole !== member.role && (
                    <small className="muted">
                      Прямая роль · {projectRoleLabels[member.role]}
                    </small>
                  )}
                {member.state !== "active" && (
                  <small className="muted">
                    {member.state === "invited" ? "Приглашён" : "Отключён"}
                  </small>
                )}
              </div>
              {admin &&
                member.direct !== false &&
                member.id !== currentUser.id &&
                !member.owner && (
                  <div className="inline-actions">
                    <button onClick={() => open({ mode: "edit", member })}>
                      Сменить роль
                    </button>
                    <button onClick={() => open({ mode: "remove", member })}>
                      Отозвать доступ
                    </button>
                  </div>
                )}
            </li>
          ))}
        </ul>
      )}
      {task && (
        <Modal
          title={
            task.mode === "add"
              ? "Добавить участника"
              : task.mode === "edit"
                ? "Сменить роль в проекте"
                : "Отозвать прямой доступ"
          }
          close={() => {
            if (!busy) {
              setTask(undefined);
              setError("");
            }
          }}
        >
          <form onSubmit={submit}>
            {task.mode === "add" ? (
              <>
                <label>
                  Email участника
                  <input
                    name="email"
                    type="email"
                    required
                    maxLength={254}
                    autoFocus
                  />
                </label>
                <RoleSelect role="guest" />
                {inviteLink && (
                  <a href={inviteLink}>Пригласить человека без аккаунта</a>
                )}
              </>
            ) : task.mode === "edit" ? (
              <>
                <p>{task.member.name}</p>
                <RoleSelect role={task.member.role} />
              </>
            ) : (
              <p>
                {task.member.name} потеряет прямой доступ к проекту «
                {project.name}». Доступ через подключённые группы сохранится.
              </p>
            )}
            {error && <Notice>{error}</Notice>}
            <button
              aria-busy={busy}
              disabled={busy}
              className={
                task.mode === "remove" ? "danger full" : "primary full"
              }
            >
              {task.mode === "remove"
                ? "Отозвать доступ"
                : task.mode === "add"
                  ? "Добавить в проект"
                  : "Сохранить роль"}
            </button>
          </form>
        </Modal>
      )}
    </section>
  );
}
