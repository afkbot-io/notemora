import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import { message, request, userSchema } from "./api";
import type { Project, User } from "./api";
import { CopyButton, Modal, Notice } from "./ui";
import { ProjectRoleSelect } from "./Projects";

export function People({
  projects,
  currentUserId,
}: {
  projects: Project[];
  currentUserId: string;
}) {
  const [users, setUsers] = useState<User[]>([]);
  const [adding, setAdding] = useState(false);
  const [invitedProject, setInvitedProject] = useState("");
  const [editingRole, setEditingRole] = useState<User>();
  const [activation, setActivation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const reload = useCallback(
    async () => setUsers(await request("/users", z.array(userSchema))),
    [],
  );
  useEffect(() => {
    void reload().catch((error) => setError(message(error)));
  }, [reload]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const result = await request(
        "/users",
        userSchema.extend({ activationToken: z.string() }),
        {
          method: "POST",
          body: {
            name: data.get("name"),
            email: data.get("email"),
            projectId: data.get("project") || null,
            projectRole: data.get("projectRole") ?? undefined,
          },
        },
      );
      setActivation(
        location.origin +
          "/activate#token=" +
          encodeURIComponent(result.activationToken),
      );
      setAdding(false);
      await reload();
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  async function saveRole(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingRole || busy) return;
    const role = new FormData(event.currentTarget).get("role");
    setBusy(true);
    setError("");
    try {
      const updated = await request(
        `/users/${editingRole.id}/role`,
        userSchema,
        {
          method: "PATCH",
          body: { owner: role === "admin" },
        },
      );
      setUsers((rows) =>
        rows.map((user) => (user.id === updated.id ? updated : user)),
      );
      setEditingRole(undefined);
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  async function toggle(user: User) {
    setBusy(true);
    setError("");
    try {
      await request("/users/" + user.id, userSchema, {
        method: "PATCH",
        body: { active: !user.active },
      });
      await reload();
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  async function renew(user: User) {
    setBusy(true);
    setError("");
    try {
      const value = await request(
        `/users/${user.id}/invitation`,
        z.object({ activationToken: z.string() }),
        { method: "POST" },
      );
      setActivation(
        location.origin +
          "/activate#token=" +
          encodeURIComponent(value.activationToken),
      );
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="section-toolbar">
        <button
          className="primary"
          onClick={() => {
            setError("");
            setInvitedProject("");
            setAdding(true);
          }}
        >
          Пригласить участника
        </button>
      </div>
      {error && !adding && !editingRole && <Notice>{error}</Notice>}
      <div className="table-wrap people-table">
        <table>
          <thead>
            <tr>
              <th>Участник</th>
              <th>Роль</th>
              <th>Состояние</th>
              <th>Действия</th>
            </tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id}>
                <td>
                  <strong>{user.name}</strong>
                  <span className="table-sub">{user.email}</span>
                </td>
                <td>
                  <span className="badge">
                    {user.owner ? "Администратор" : "Участник"}
                  </span>
                </td>
                <td>
                  <span className={"badge " + (user.active ? "success" : "")}>
                    {
                      {
                        active: "Активен",
                        invited: "Приглашён",
                        disabled: "Отключён",
                      }[user.state]
                    }
                  </span>
                </td>
                <td>
                  {user.active && user.id !== currentUserId && (
                    <button
                      disabled={busy}
                      onClick={() => {
                        setError("");
                        setEditingRole(user);
                      }}
                    >
                      Сменить роль
                    </button>
                  )}
                  {!user.owner && (
                    <>
                      {user.state !== "invited" && (
                        <button
                          disabled={busy}
                          onClick={() => void toggle(user)}
                        >
                          {user.active ? "Отключить" : "Включить"}
                        </button>
                      )}
                      {!user.active && (
                        <button
                          disabled={busy}
                          onClick={() => void renew(user)}
                        >
                          Новая ссылка
                        </button>
                      )}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {adding && (
        <Modal title="Пригласить участника" close={() => setAdding(false)}>
          <form onSubmit={submit}>
            <label>
              Имя
              <input name="name" required maxLength={160} autoFocus />
            </label>
            <label>
              Email
              <input name="email" type="email" required />
            </label>
            {projects.length > 0 && (
              <>
                <label>
                  Проект
                  <select
                    name="project"
                    value={invitedProject}
                    onChange={(event) => setInvitedProject(event.target.value)}
                    aria-describedby="invite-project-help"
                  >
                    <option value="">Без проекта</option>
                    {projects.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                </label>
                {invitedProject && <ProjectRoleSelect name="projectRole" />}
                <p className="muted small" id="invite-project-help">
                  После активации участнику будут доступны сайты выбранного
                  проекта.
                </p>
              </>
            )}
            <p className="muted small">Скопируйте ссылку после создания.</p>
            {error && <Notice>{error}</Notice>}
            <button className="primary full" disabled={busy}>
              Создать приглашение
            </button>
          </form>
        </Modal>
      )}
      {editingRole && (
        <Modal
          title="Сменить роль"
          close={() => {
            if (!busy) {
              setEditingRole(undefined);
              setError("");
            }
          }}
        >
          <p>
            {editingRole.name} · {editingRole.email}
          </p>
          <form onSubmit={saveRole}>
            <label>
              Роль
              <select
                name="role"
                defaultValue={editingRole.owner ? "admin" : "member"}
                autoFocus
              >
                <option value="member">Участник</option>
                <option value="admin">Администратор</option>
              </select>
            </label>
            <p className="muted small">
              Администратор управляет аккаунтами и имеет доступ ко всем
              проектам.
            </p>
            {error && <Notice>{error}</Notice>}
            <button className="primary full" disabled={busy}>
              Сохранить роль
            </button>
          </form>
        </Modal>
      )}
      {activation && (
        <Modal title="Ссылка активации" close={() => setActivation("")}>
          <p>Одноразовая ссылка на 24 часа.</p>
          <textarea
            readOnly
            rows={4}
            value={activation}
            data-review-private
            aria-label="Одноразовая ссылка активации"
          />
          <CopyButton className="primary" value={activation}>
            Копировать ссылку
          </CopyButton>
        </Modal>
      )}
    </>
  );
}
