import { useEffect, useId, useRef, useState } from "react";
import { z } from "zod";
import { message as errorText, request } from "./api";
import { Notice } from "./ui";
const roles = [
  ["guest", "Гость"],
  ["member", "Член команды"],
] as const;
type Role = (typeof roles)[number][0];
const defaultRole = roles[0][0];
type Method = "POST" | "PATCH" | "PUT" | "DELETE";
type Group = {
  id: string;
  name: string;
  role: Role | null;
  editable: boolean;
  memberCount: number;
  projectCount: number;
};
type Participant = { id: string; name: string; account: string; role: Role };
const roleSchema = z.enum(["guest", "member"]);
const groupSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: roleSchema.nullable(),
  editable: z.boolean(),
  memberCount: z.number(),
  projectCount: z.number(),
});
const memberSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role: roleSchema,
});
const groupApi = {
  list: (path: string, signal: AbortSignal) =>
    request<Group[]>(path, z.array(groupSchema), { signal }),
  members: async (path: string, signal: AbortSignal): Promise<Participant[]> =>
    (await request(path, z.array(memberSchema), { signal })).map(
      ({ email, ...member }) => ({ ...member, account: email }),
    ),
  create: (path: string, body: object) =>
    request(path, z.object({ id: z.string() }), { method: "POST", body }),
  change: (method: Exclude<Method, "POST">, path: string, body?: object) =>
    request(path, z.union([z.object({ ok: z.boolean() }), z.undefined()]), {
      method,
      body,
    }),
};

export function ParticipantGroups({
  projectId,
  onAccessChange,
}: {
  projectId: string;

  onAccessChange: () => void;
}) {
  type Confirmation = {
    text: string;
    label: string;
    path: string;
    success: string;
  };
  const id = useId();
  const base = `/projects/${projectId}/groups`;
  const api = groupApi;
  const [groups, setGroups] = useState<Group[]>();
  const [roster, setRoster] = useState<{
    groupId: string;
    members: Participant[];
  }>();
  const [selected, setSelected] = useState("");
  const [revision, setRevision] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [rosterError, setRosterError] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [confirm, setConfirm] = useState<Confirmation>();
  const [busy, setBusy] = useState(false);
  const confirmField = useRef<HTMLDivElement>(null);
  useEffect(() => confirmField.current?.focus(), [confirm]);
  const group = groups?.find((item) => item.id === selected);
  const groupId = group?.id;
  const editable = group?.editable ?? false;
  const members = roster?.groupId === groupId ? roster?.members : undefined;
  const groupPath = `${base}/${groupId}`;

  useEffect(() => {
    const controller = new AbortController();
    setLoadError("");
    void api
      .list(base, controller.signal)
      .then((rows) => {
        if (controller.signal.aborted) return;
        setGroups(rows);
        setSelected((previous) =>
          rows.some((row) => row.id === previous)
            ? previous
            : (rows.find((item) => item.role)?.id ?? rows[0]?.id ?? ""),
        );
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setLoadError(errorText(failure));
      });
    return () => controller.abort();
  }, [api, base, revision]);

  useEffect(() => {
    if (!groupId || !editable) return;
    const controller = new AbortController();
    setRosterError("");
    void api
      .members(`${groupPath}/members`, controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) setRoster({ groupId, members: rows });
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setRosterError(errorText(failure));
      });
    return () => controller.abort();
  }, [api, editable, groupId, groupPath, revision]);

  async function change(
    method: Method,
    path: string,
    success: string,
    body?: object,
    form?: HTMLFormElement,
  ) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      if (method === "POST") {
        const created = await api.create(path, body ?? {});
        setSelected(created.id);
      } else {
        await api.change(method, path, body);
      }
      form?.reset();
      setConfirm(undefined);
      setRevision((value) => value + 1);
      setStatus(success);
      if (method !== "POST" && method !== "PATCH") onAccessChange();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="participant-groups" aria-labelledby={id + "-title"}>
      <h3 id={id + "-title"}>{"Группы участников"}</h3>
      <p className="muted">
        {
          "Подключайте одну группу к нескольким проектам. Изменения состава действуют во всех подключённых проектах."
        }
      </p>
      {loadError && <Notice>{loadError}</Notice>}
      {loadError && (
        <button type="button" onClick={() => setRevision((value) => value + 1)}>
          {"Повторить загрузку"}
        </button>
      )}
      {!groups && !loadError && <p role="status">{"Загрузка групп…"}</p>}
      <fieldset className="group-fields" disabled={busy}>
        {groups &&
          (groups.length ? (
            <label>
              {"Группа"}
              <select
                value={selected}
                onChange={(event) => {
                  setRosterError("");
                  setError("");
                  setStatus("");
                  setConfirm(undefined);
                  setSelected(event.target.value);
                }}
              >
                <option value="" disabled>
                  {"Выберите группу"}
                </option>
                {groups.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.role ? "" + item.name + " · подключена" : item.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="muted">
              {
                "Нет групп. Создайте первую, чтобы выдать доступ нескольким участникам."
              }
            </p>
          ))}
        {groups && (
          <details open={groups.length === 0 || undefined}>
            <summary>{"Новая группа"}</summary>
            <form
              className="group-form"
              onSubmit={(event) => {
                event.preventDefault();
                const form = event.currentTarget;
                const name = new FormData(form).get("name");
                void change("POST", base, "Группа создана", { name }, form);
              }}
            >
              <label>
                {"Название группы"}
                <input name="name" required maxLength={120} />
              </label>
              <button className="primary" type="submit">
                {"Создать группу"}
              </button>
            </form>
          </details>
        )}
        {group && (
          <div className="group-stack" key={group.id}>
            <p className="muted">
              {"Участников " +
                group.memberCount +
                " · проектов " +
                group.projectCount +
                ""}
            </p>
            <form
              key={group.id + group.role}
              className="group-form"
              onSubmit={(event) => {
                event.preventDefault();
                const role = new FormData(event.currentTarget).get("role");
                void change(
                  "PUT",
                  groupPath,
                  group.role ? "Доступ обновлён" : "Группа подключена",
                  { role },
                );
              }}
            >
              <RoleField
                label={"Максимальная роль в проекте"}
                role={group.role ?? defaultRole}
                aria-describedby={id + "-cap"}
              />
              <p className="muted" id={id + "-cap"}>
                {
                  "Роль в проекте ограничена ролью участника в группе и выбранным максимумом."
                }
              </p>
              <div className="inline-actions">
                <button className="primary" type="submit">
                  {group.role ? "Сохранить доступ" : "Подключить к проекту"}
                </button>
                {group.role && (
                  <button
                    type="button"
                    onClick={() =>
                      setConfirm({
                        text: "Доступ через группу в этом проекте будет отозван.",
                        label: "Отключить от проекта",
                        path: groupPath,
                        success: "Группа отключена",
                      })
                    }
                  >
                    {"Отключить от проекта"}
                  </button>
                )}
              </div>
            </form>
            {editable ? (
              <div className="group-stack">
                <h3>{"Состав группы"}</h3>
                {rosterError && <Notice>{rosterError}</Notice>}
                {rosterError && (
                  <button
                    type="button"
                    onClick={() => setRevision((value) => value + 1)}
                  >
                    {"Повторить загрузку"}
                  </button>
                )}
                {!members && !rosterError && (
                  <p role="status">{"Загрузка участников…"}</p>
                )}
                {members?.length === 0 && (
                  <p className="muted">{"В группе пока нет участников."}</p>
                )}
                {members?.map((member) => (
                  <div key={member.id} className="group-member">
                    <div className="break-all">
                      <strong>{member.name}</strong>
                      <p className="muted">{member.account}</p>
                    </div>
                    <form
                      className="group-form"
                      key={member.role}
                      onSubmit={(event) => {
                        event.preventDefault();
                        const role = new FormData(event.currentTarget).get(
                          "role",
                        );
                        if (role !== member.role)
                          void change(
                            "PUT",
                            groupPath + "/members",
                            "Роль обновлена",
                            { email: member.account, role },
                          );
                      }}
                    >
                      <RoleField
                        label={"Роль участника " + member.name + ""}
                        role={member.role}
                      />
                      <div className="inline-actions">
                        <button type="submit">{"Сохранить роль"}</button>
                        <button
                          type="button"
                          onClick={() =>
                            setConfirm({
                              text:
                                "Убрать " +
                                member.name +
                                " из группы во всех подключённых проектах?",
                              label: "Убрать из группы",
                              path: groupPath + "/members/" + member.id,
                              success: "Участник удалён из группы",
                            })
                          }
                        >
                          {"Убрать из группы"}
                        </button>
                      </div>
                    </form>
                  </div>
                ))}
                <form
                  className="group-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const form = event.currentTarget;
                    const values = new FormData(form);
                    void change(
                      "PUT",
                      groupPath + "/members",
                      "Участник добавлен в группу",
                      {
                        email: values.get("account"),
                        role: values.get("role"),
                      },
                      form,
                    );
                  }}
                >
                  <p className="muted">
                    {"Добавляйте тех, у кого уже есть аккаунт в сервисе."}
                  </p>
                  <label>
                    {"Email участника"}
                    <input
                      name="account"
                      type="email"
                      required
                      maxLength={254}
                    />
                  </label>
                  <RoleField label={"Роль в группе"} role={defaultRole} />
                  <button className="primary" type="submit">
                    {"Добавить в группу"}
                  </button>
                </form>
                <details>
                  <summary>{"Управление группой"}</summary>
                  <form
                    key={group.name}
                    className="group-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const name = new FormData(event.currentTarget).get(
                        "name",
                      );
                      void change("PATCH", groupPath, "Группа переименована", {
                        name,
                      });
                    }}
                  >
                    <label>
                      {"Название группы"}
                      <input
                        name="name"
                        defaultValue={group.name}
                        required
                        maxLength={120}
                      />
                    </label>
                    <div className="inline-actions">
                      <button type="submit">{"Переименовать"}</button>
                      <button
                        className="danger"
                        type="button"
                        onClick={() =>
                          setConfirm({
                            text: "Удаление группы отзовёт доступ через неё во всех подключённых проектах.",
                            label: "Удалить группу",
                            path: groupPath + "/definition",
                            success: "Группа удалена",
                          })
                        }
                      >
                        {"Удалить группу"}
                      </button>
                    </div>
                  </form>
                </details>
              </div>
            ) : (
              <p className="muted">{"Составом управляет владелец группы."}</p>
            )}
          </div>
        )}
        {confirm && (
          <div
            className="group-confirm"
            ref={confirmField}
            tabIndex={-1}
            aria-labelledby={id + "-confirm"}
            role="group"
          >
            <p id={id + "-confirm"}>{confirm.text}</p>
            <div className="inline-actions">
              <button
                className="danger"
                type="button"
                onClick={() =>
                  void change("DELETE", confirm.path, confirm.success)
                }
              >
                {confirm.label}
              </button>
              <button type="button" onClick={() => setConfirm(undefined)}>
                {"Отмена"}
              </button>
            </div>
          </div>
        )}
        {error && <Notice>{error}</Notice>}
        {status && (
          <p className="muted" role="status">
            {status}
          </p>
        )}
      </fieldset>
    </section>
  );
}

function RoleField({
  label,
  role,
  ...props
}: {
  label: string;
  role: Role;
  "aria-describedby"?: string;
}) {
  return (
    <label>
      {label}
      <select name="role" defaultValue={role} {...props}>
        {roles.map(([value, name]) => (
          <option value={value} key={value}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}
