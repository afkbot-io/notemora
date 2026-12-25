import { useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod/mini";
import { message, request, userSchema } from "./api";
import type { Project, User } from "./api";
import { CopyButton, Empty, Modal, Notice } from "./ui";
import { RoleSelect } from "./roles";
import { useCollection } from "./useCollection";

const accountsSchema = z.array(userSchema);

export function People({
  project,
  inviteOnOpen,
  currentUserId,
}: {
  project?: Project;
  inviteOnOpen: boolean;
  currentUserId: string;
}) {
  const accounts = useCollection("/users", accountsSchema);
  const [state, setState] = useState("");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(inviteOnOpen);
  const [withProject, setWithProject] = useState(
    inviteOnOpen && Boolean(project),
  );
  const [editingRole, setEditingRole] = useState<User>();
  const [activation, setActivation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const users = accounts.data?.filter(
    (user) =>
      (!state || state === user.state) &&
      (user.name + " " + user.email)
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const result = await request(
        "/users",
        z.extend(userSchema, { activationToken: z.string() }),
        {
          method: "POST",
          body: {
            name: data.get("name"),
            email: data.get("email"),
            projectId: withProject ? project?.id : null,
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
      accounts.reload();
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
      await request(`/users/${editingRole.id}/role`, userSchema, {
        method: "PATCH",
        body: { owner: role === "admin" },
      });
      accounts.reload();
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
      accounts.reload();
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
      <div className="workspace-toolbar">
        <label className="workspace-search">
          Поиск аккаунтов
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Имя или email"
          />
        </label>
        <select
          aria-label="Состояние аккаунта"
          value={state}
          onChange={(e) => setState(e.target.value)}
        >
          <option value="">Все состояния</option>
          <option value="active">Активные</option>
          <option value="invited">Приглашённые</option>
          <option value="disabled">Отключённые</option>
        </select>
        <button
          className="primary"
          onClick={() => {
            setError("");
            setWithProject(false);
            setAdding(true);
          }}
        >
          Пригласить участника
        </button>
      </div>
      {error && !adding && !editingRole && <Notice>{error}</Notice>}
      {accounts.error && (
        <>
          <Notice>{accounts.error}</Notice>
          <button onClick={accounts.reload}>Повторить</button>
        </>
      )}
      {!accounts.data && !accounts.error && (
        <p className="busy" role="status">
          Загружаем аккаунты…
        </p>
      )}
      {users?.length === 0 && (
        <Empty
          title={query || state ? "Аккаунты не найдены" : "Нет аккаунтов"}
        />
      )}
      {users && users.length > 0 && (
        <ul className="workspace-list" aria-label="Аккаунты сервиса">
          {users.map((user) => (
            <li className="workspace-list-row" key={user.id}>
              <div className="workspace-identity">
                <strong>{user.name}</strong>
                <span className="muted small">{user.email}</span>
              </div>
              <div className="workspace-member-role">
                <span className="badge">
                  {user.owner ? "Администратор сервиса" : "Участник"}
                </span>
                <small className="muted">
                  {
                    {
                      active: "Активен",
                      invited: "Приглашён",
                      disabled: "Отключён",
                    }[user.state]
                  }
                </small>
              </div>
              <div className="inline-actions">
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
                {!user.owner && user.state !== "invited" && (
                  <button disabled={busy} onClick={() => void toggle(user)}>
                    {user.active ? "Отключить" : "Включить"}
                  </button>
                )}
                {!user.owner && !user.active && (
                  <button disabled={busy} onClick={() => void renew(user)}>
                    Новая ссылка
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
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
            {project && (
              <>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={withProject}
                    onChange={(event) => setWithProject(event.target.checked)}
                  />
                  <span>Добавить в проект «{project.name}»</span>
                </label>
                {withProject && <RoleSelect name="projectRole" role="guest" />}
              </>
            )}
            <p className="muted small">Скопируйте ссылку после создания.</p>
            {error && <Notice>{error}</Notice>}
            <button className="primary full" aria-busy={busy} disabled={busy}>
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
            <button className="primary full" aria-busy={busy} disabled={busy}>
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
