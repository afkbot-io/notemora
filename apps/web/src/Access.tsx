import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod/mini";
import { canManageProject, date, message, request, tokenSchema } from "./api";
import type { Project, Token } from "./api";
import { CopyButton, Empty, Modal, Notice } from "./ui";
import { McpSetup } from "./McpSetup";

const scopeLabels: Readonly<Record<string, string>> = {
  "comments:read": "Чтение комментариев",
  "screenshots:read": "Просмотр снимков",
  "comments:write": "Ответы и отметки",
  "sites:publish": "Публикация сайтов",
};
const expirationDate = new Intl.DateTimeFormat("ru", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function Tokens({ projects }: { projects: Project[] }) {
  const [tokens, setTokens] = useState<Token[]>([]);
  const [tokenQuery, setTokenQuery] = useState("");
  const needle = tokenQuery.trim().toLocaleLowerCase();
  const matches = tokens.filter((token) =>
    [
      token.name,
      ...token.scopes,
      ...token.scopes.map((scope) => scopeLabels[scope]),
      ...(token.projectAccess === "all"
        ? ["Все доступные проекты"]
        : token.projectIds.map(
            (id) => projects.find((p) => p.id === id)?.name,
          )),
    ].some((value) => value?.toLocaleLowerCase().includes(needle)),
  );
  const [creating, setCreating] = useState(false);
  const [projectAccess, setProjectAccess] = useState<"selected" | "all">(
    "selected",
  );
  const [secret, setSecret] = useState("");
  const [projectSearch, setProjectSearch] = useState("");
  const [read, setRead] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState("");
  const reload = useCallback(
    async () => setTokens(await request("/tokens", z.array(tokenSchema))),
    [],
  );
  useEffect(() => {
    void reload().catch((error) => setError(message(error)));
  }, [reload]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const projectIds = projectAccess === "all" ? [] : data.getAll("projects");
    if (
      projectAccess === "selected" &&
      (projectIds.length === 0 || projectIds.length > 50)
    ) {
      setError(
        projectIds.length === 0
          ? "Выберите хотя бы один проект"
          : "Для одного токена можно выбрать до 50 проектов",
      );
      form.querySelector<HTMLInputElement>('input[name="projects"]')?.focus();
      return;
    }
    const scopes = [
      ...(read ? ["comments:read"] : []),
      ...(data.has("screenshots") ? ["screenshots:read"] : []),
      ...(read && data.has("write") ? ["comments:write"] : []),
      ...(data.has("publish") ? ["sites:publish"] : []),
    ];
    if (!scopes.length) {
      setError("Выберите разрешение");
      return;
    }
    if (
      data.has("publish") &&
      !projects.some(
        (project) =>
          (projectAccess === "all" || projectIds.includes(project.id)) &&
          canManageProject(project.role),
      )
    ) {
      setError("Выберите хотя бы один проект, где вы можете публиковать сайты");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await request(
        "/tokens",
        z.extend(tokenSchema, { secret: z.string() }),
        {
          method: "POST",
          body: {
            name: data.get("name"),
            projectIds,
            projectAccess,
            scopes,
            expiresInDays: Number(data.get("days")),
          },
        },
      );
      setSecret(result.secret);
      setCreating(false);
      await reload();
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  async function revoke(id: string) {
    setBusy(true);
    setError("");
    try {
      await request("/tokens/" + id, z.undefined(), { method: "DELETE" });
      setConfirm("");
      await reload();
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <McpSetup />
      <section className="token-section" aria-labelledby="token-title">
        <div className="section-toolbar token-toolbar">
          <h2 id="token-title">Персональные токены</h2>
          <button
            className="primary"
            onClick={() => {
              setError("");
              setProjectAccess(projects.length ? "selected" : "all");
              setProjectSearch("");
              setRead(true);
              setCreating(true);
            }}
          >
            Выпустить токен
          </button>
        </div>
        {error && !creating && !secret && <Notice>{error}</Notice>}
        {tokens.length > 0 && (
          <input
            className="token-search"
            type="search"
            aria-label="Поиск токенов"
            placeholder="Токен, проект или разрешение"
            value={tokenQuery}
            onChange={(event) => setTokenQuery(event.target.value)}
          />
        )}
        {matches.length ? (
          <ul className="token-list">
            {matches.map((token) => {
              const expired = Date.parse(token.expiresAt) <= Date.now();
              const scopes = Object.entries(scopeLabels)
                .filter(([scope]) => token.scopes.includes(scope))
                .map(([, label]) => label);
              return (
                <li className="token-row" key={token.id}>
                  <div>
                    <h3>{token.name}</h3>
                    <span className="table-sub">
                      {token.projectAccess === "all"
                        ? "Все доступные проекты"
                        : token.projectIds
                            .map(
                              (id) =>
                                projects.find((p) => p.id === id)?.name ??
                                "Проект недоступен",
                            )
                            .join(", ")}
                    </span>
                  </div>
                  <div>
                    <span className="field-caption">Права</span>
                    <ul className="token-scopes">
                      {scopes.map((label) => (
                        <li key={label}>{label}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <span className="field-caption">Срок действия</span>
                    {token.revoked || expired ? (
                      <span className="badge">
                        {token.revoked ? "Отозван" : "Истёк"}
                      </span>
                    ) : (
                      <time dateTime={token.expiresAt}>
                        До {expirationDate.format(new Date(token.expiresAt))}
                      </time>
                    )}
                    <span className="table-sub">
                      {token.lastUsedAt
                        ? "Использован " + date(token.lastUsedAt)
                        : "Ещё не использован"}
                    </span>
                  </div>
                  {!token.revoked && !expired && (
                    <div className="inline-actions token-actions">
                      {confirm === token.id ? (
                        <>
                          <button
                            className="danger"
                            disabled={busy}
                            onClick={() => void revoke(token.id)}
                          >
                            Подтвердить отзыв
                          </button>
                          <button
                            disabled={busy}
                            onClick={() => setConfirm("")}
                          >
                            Отмена
                          </button>
                        </>
                      ) : (
                        <button
                          disabled={busy}
                          onClick={() => setConfirm(token.id)}
                        >
                          Отозвать
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <Empty
            title={
              tokens.length
                ? "Токены не найдены"
                : projects.length
                  ? "Нет токенов"
                  : "Вам пока недоступны проекты"
            }
          />
        )}
      </section>

      {creating && (
        <Modal
          title="Новый персональный токен"
          close={() => {
            if (!busy) {
              setCreating(false);
              setError("");
            }
          }}
        >
          <form onSubmit={submit}>
            <label>
              Название
              <input
                name="name"
                required
                maxLength={100}
                placeholder="Рабочий агент"
                autoFocus
              />
            </label>
            <fieldset>
              <legend>Доступ к проектам</legend>
              <label className="check">
                <input
                  type="radio"
                  name="projectAccess"
                  value="selected"
                  checked={projectAccess === "selected"}
                  onChange={() => setProjectAccess("selected")}
                  disabled={!projects.length}
                />
                Выбранные проекты
              </label>
              <label className="check">
                <input
                  type="radio"
                  name="projectAccess"
                  value="all"
                  checked={projectAccess === "all"}
                  onChange={() => setProjectAccess("all")}
                />
                Все доступные проекты
              </label>
              {projectAccess === "selected" && (
                <>
                  {projects.length > 8 && (
                    <label>
                      Поиск проектов
                      <input
                        type="search"
                        value={projectSearch}
                        onChange={(event) =>
                          setProjectSearch(event.target.value)
                        }
                      />
                    </label>
                  )}
                  <div className="agent-project-list">
                    {projects.map((project) => (
                      <label
                        className="check"
                        key={project.id}
                        style={
                          project.name
                            .toLocaleLowerCase()
                            .includes(projectSearch.trim().toLocaleLowerCase())
                            ? undefined
                            : { display: "none" }
                        }
                      >
                        <input
                          type="checkbox"
                          name="projects"
                          value={project.id}
                        />
                        <span>{project.name}</span>
                      </label>
                    ))}
                  </div>
                </>
              )}
            </fieldset>
            <fieldset>
              <legend>Разрешения</legend>
              <label className="check">
                <input
                  type="checkbox"
                  checked={read}
                  onChange={(event) => setRead(event.target.checked)}
                />
                Чтение комментариев
              </label>
              <label className="check">
                <input type="checkbox" name="screenshots" defaultChecked />
                Просмотр снимков
              </label>
              <label className="check">
                <input type="checkbox" name="write" disabled={!read} />
                Ответы на комментарии
              </label>
              {projects.some((project) => canManageProject(project.role)) && (
                <label className="check">
                  <input type="checkbox" name="publish" />
                  Публикация сайтов в выбранных проектах, где у вас есть право
                  публикации
                </label>
              )}
            </fieldset>
            <label>
              Срок действия в днях
              <input
                name="days"
                type="number"
                inputMode="numeric"
                required
                min={1}
                max={365}
                step={1}
                defaultValue={30}
                aria-describedby="agent-token-lifetime"
              />
              <span className="muted small" id="agent-token-lifetime">
                От 1 до 365 дней
              </span>
            </label>
            {error && <Notice>{error}</Notice>}
            <button aria-busy={busy} disabled={busy} className="primary full">
              Выпустить токен
            </button>
          </form>
        </Modal>
      )}
      {secret && (
        <Modal title="Сохраните токен" close={() => setSecret("")}>
          <p>Токен показывается один раз.</p>
          <textarea
            readOnly
            rows={3}
            value={secret}
            aria-label="Новый персональный токен"
            data-review-private
          />
          <CopyButton className="primary" value={secret}>
            Копировать токен
          </CopyButton>
        </Modal>
      )}
    </>
  );
}

export function Sessions() {
  const schema = z.array(
    z.object({
      id: z.string(),
      createdAt: z.string(),
      expiresAt: z.string(),
      lastUsedAt: z.nullable(z.string()),
      current: z.boolean(),
    }),
  );
  const [rows, setRows] = useState<z.infer<typeof schema>>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    void request("/auth/sessions", schema)
      .then(setRows)
      .catch((error) => setError(message(error)));
  }, []);
  async function revoke(id: string) {
    try {
      await request("/auth/sessions/" + id, z.undefined(), {
        method: "DELETE",
      });
      setRows((value) => value.filter((row) => row.id !== id));
    } catch (error) {
      setError(message(error));
    }
  }
  return (
    <section className="setup-panel">
      <h2>Сессии аккаунта</h2>
      {rows.map((row) => (
        <div className="person-row" key={row.id}>
          <span>
            {row.current ? "Текущая сессия" : "Другой вход"}
            <span className="table-sub">Вход {date(row.createdAt)}</span>
          </span>
          {!row.current && (
            <button onClick={() => void revoke(row.id)}>Завершить</button>
          )}
        </div>
      ))}
      {error && <Notice>{error}</Notice>}
    </section>
  );
}
