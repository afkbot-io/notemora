import { useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod/mini";
import { groupsSchema, message, projectRoleLabels, request } from "./api";
import { RoleSelect } from "./roles";
import { Empty, Modal, Notice } from "./ui";
import { useCollection } from "./useCollection";

const rosterSchema = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    role: z.enum(["guest", "member"]),
  }),
);
type Member = z.infer<typeof rosterSchema>[number];
type Task =
  | { kind: "create" | "rename" | "add-member" }
  | { kind: "remove-group" }
  | { kind: "edit-member" | "remove-member"; member: Member };
const titles = {
  create: "Новая группа",
  rename: "Переименовать группу",
  "remove-group": "Удалить группу",
  "add-member": "Добавить участника в группу",
  "edit-member": "Сменить роль в группе",
  "remove-member": "Убрать из группы",
};
const groupBase = "/groups";

export function ParticipantGroups() {
  const groups = useCollection(groupBase, groupsSchema);
  const [picked, setPicked] = useState("");
  const [query, setQuery] = useState("");
  const [task, setTask] = useState<Task>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const group =
    groups.data?.find(({ id }) => id === picked) ?? groups.data?.[0];
  const base = group && `${groupBase}/${group.id}`;
  const roster = useCollection(base ? base + "/members" : null, rosterSchema);
  const visible = groups.data?.filter((item) =>
    item.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );

  function open(next: Task) {
    setTask(next);
    setError("");
    setFeedback("");
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !task || (!base && task.kind !== "create")) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      if (task.kind === "create") {
        const created = await request(groupBase, z.object({ id: z.string() }), {
          method: "POST",
          body: { name: data.get("name") },
        });
        setPicked(created.id);
        setQuery("");
      } else if (task.kind === "rename") {
        await request(base ?? groupBase, z.object({ ok: z.boolean() }), {
          method: "PATCH",
          body: { name: data.get("name") },
        });
      } else if (
        task.kind === "remove-group" ||
        task.kind === "remove-member"
      ) {
        await request(
          task.kind === "remove-group"
            ? base + "/definition"
            : base + "/members/" + task.member.id,
          z.undefined(),
          { method: "DELETE" },
        );
        if (task.kind === "remove-group") setPicked("");
      } else {
        const email =
          task.kind === "edit-member" ? task.member.email : data.get("email");
        await request(base + "/members", z.object({ ok: z.boolean() }), {
          method: "PUT",
          body: { email, role: data.get("role") },
        });
      }
      groups.reload();
      if (
        task.kind === "add-member" ||
        task.kind === "remove-member" ||
        task.kind === "edit-member"
      )
        roster.reload();
      setTask(undefined);
      setFeedback(
        task.kind === "remove-group"
          ? "Группа удалена."
          : "Изменения сохранены.",
      );
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="workspace-actions">
        <button className="primary" onClick={() => open({ kind: "create" })}>
          Создать группу
        </button>
      </div>
      {groups.error && (
        <>
          <Notice>{groups.error}</Notice>
          <button onClick={groups.reload}>Повторить</button>
        </>
      )}
      {!groups.data && !groups.error && (
        <p className="busy" role="status">
          Загружаем группы…
        </p>
      )}
      {feedback && (
        <p className="workspace-feedback" role="status">
          {feedback}
        </p>
      )}
      {groups.data?.length === 0 && (
        <Empty title="Групп пока нет">
          <p>
            Создайте группу, добавьте людей и подключите её в настройках
            проекта.
          </p>
        </Empty>
      )}
      {groups.data && groups.data.length > 0 && (
        <div className="groups-directory">
          <section className="workspace-card">
            <label>
              Поиск групп
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <ul className="group-index" aria-label="Группы">
              {visible?.map((row) => (
                <li key={row.id}>
                  <button
                    aria-pressed={group?.id === row.id}
                    onClick={() => {
                      setPicked(row.id);
                      setFeedback("");
                    }}
                  >
                    <strong>{row.name}</strong>
                    <span className="muted small">
                      Участники {row.memberCount}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {visible?.length === 0 && (
              <p className="muted">Группы не найдены.</p>
            )}
          </section>
          {group && (
            <section className="workspace-card" aria-label="Состав группы">
              <div className="workspace-card-heading">
                <div>
                  <h2>{group.name}</h2>
                  <p className="muted small">
                    Подключено проектов {group.projectCount}
                  </p>
                </div>
                <div className="inline-actions">
                  <button onClick={() => open({ kind: "rename" })}>
                    Переименовать
                  </button>
                  <button
                    className="primary"
                    onClick={() => open({ kind: "add-member" })}
                  >
                    Добавить участника
                  </button>
                </div>
              </div>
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
              {roster.data?.length === 0 && (
                <p className="muted">В группе пока нет участников.</p>
              )}
              {roster.data && roster.data.length > 0 && (
                <ul className="workspace-list workspace-list-compact">
                  {roster.data.map((member) => (
                    <li className="workspace-list-row" key={member.id}>
                      <div className="workspace-identity">
                        <strong>{member.name}</strong>
                        <span className="muted small">{member.email}</span>
                      </div>
                      <div className="workspace-member-role">
                        <span className="badge">
                          {projectRoleLabels[member.role]}
                        </span>
                      </div>
                      <div className="inline-actions">
                        <button
                          onClick={() => open({ kind: "edit-member", member })}
                        >
                          Сменить роль
                        </button>
                        <button
                          onClick={() =>
                            open({ kind: "remove-member", member })
                          }
                        >
                          Убрать
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <button
                className="danger"
                onClick={() => open({ kind: "remove-group" })}
              >
                Удалить группу
              </button>
            </section>
          )}
        </div>
      )}
      {task && (
        <Modal
          title={titles[task.kind]}
          close={() => {
            if (!busy) {
              setTask(undefined);
              setError("");
            }
          }}
        >
          <form onSubmit={submit}>
            {(task.kind === "create" || task.kind === "rename") && (
              <label>
                Название группы
                <input
                  name="name"
                  required
                  maxLength={120}
                  autoFocus
                  defaultValue={task.kind === "rename" ? group?.name : ""}
                />
              </label>
            )}
            {task.kind === "add-member" && (
              <label>
                Email участника
                <input
                  type="email"
                  name="email"
                  required
                  maxLength={254}
                  autoFocus
                />
              </label>
            )}
            {(task.kind === "add-member" || task.kind === "edit-member") && (
              <RoleSelect
                group
                label="Роль в группе"
                role={task.kind === "edit-member" ? task.member.role : "guest"}
              />
            )}
            {task.kind === "remove-member" && (
              <p>
                {task.member.name} потеряет доступ через эту группу ко всем
                подключённым проектам.
              </p>
            )}
            {task.kind === "remove-group" && (
              <p>
                Доступ через группу «{group?.name}» будет отозван во всех
                подключённых проектах.
              </p>
            )}
            {error && <Notice>{error}</Notice>}
            <button
              className={
                (task.kind === "remove-group" || task.kind === "remove-member"
                  ? "danger"
                  : "primary") + " full"
              }
              aria-busy={busy}
              disabled={busy}
            >
              {task.kind === "create"
                ? "Создать группу"
                : task.kind === "add-member"
                  ? "Добавить в группу"
                  : task.kind === "remove-group" ||
                      task.kind === "remove-member"
                    ? titles[task.kind]
                    : "Сохранить"}
            </button>
          </form>
        </Modal>
      )}
    </>
  );
}
