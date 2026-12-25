import { Icon } from "./Icon";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { z } from "zod/mini";
import {
  ApiError,
  meSchema,
  message,
  projectSchema,
  request,
  setCsrf,
} from "./api";
import type { Me, Project } from "./api";
import { Notice } from "./ui";
import { SignIn, AuthorizeWidget } from "./Auth";
const Projects = lazy(() =>
  import("./Projects").then((m) => ({ default: m.Projects })),
);
const Accounts = lazy(() =>
  import("./People").then((m) => ({ default: m.People })),
);
const ProjectPeople = lazy(() => import("./ProjectPeople"));
const Groups = lazy(() =>
  import("./ParticipantGroups").then((m) => ({ default: m.ParticipantGroups })),
);
const Tokens = lazy(() =>
  import("./Access").then((m) => ({ default: m.Tokens })),
);
const Discussions = lazy(() =>
  import("./Discussions").then((m) => ({ default: m.Discussions })),
);
const MyWork = lazy(() => import("./MyWork"));
import { Appearance } from "./Appearance";
const Sessions = lazy(() =>
  import("./Access").then((m) => ({ default: m.Sessions })),
);
const Sites = lazy(() => import("./Sites").then((m) => ({ default: m.Sites })));
const SiteViewer = lazy(() =>
  import("./SiteViewer").then((m) => ({ default: m.SiteViewer })),
);
type Tab =
  | "threads"
  | "work"
  | "appearance"
  | "sites"
  | "projects"
  | "people"
  | "groups"
  | "accounts"
  | "tokens";
const tabPaths = {
  threads: "/",
  work: "/my-work",
  appearance: "/appearance",
  sites: "/sites",
  projects: "/projects",
  people: "/people",
  groups: "/groups",
  accounts: "/accounts",
  tokens: "/tokens",
} satisfies Record<Tab, string>;
const labels: Record<Tab, string> = {
  threads: "Обсуждения",
  work: "Моя работа",
  appearance: "Оформление",
  sites: "Сайты",
  projects: "Настройки проекта",
  people: "Участники",
  groups: "Группы",
  accounts: "Аккаунты",
  tokens: "Доступ агенту",
};
const tabs: Tab[] = [
  "threads",
  "work",
  "appearance",
  "sites",
  "projects",
  "people",
  "groups",
  "accounts",
  "tokens",
];

function currentTab(pathname = location.pathname) {
  const path = pathname.replace(/\/$/, "") || "/";
  if (path === "/notifications") return "work";
  return tabs.find((tab) => tabPaths[tab] === path);
}

function savedProject(userId: string) {
  try {
    return localStorage.getItem("notemora.project." + userId);
  } catch {
    return null;
  }
}

function tabLink(
  tab: Tab,
  projectId: string,
  filters: Record<string, string> = {},
) {
  const query = new URLSearchParams(filters);
  if (projectId) query.set("project", projectId);
  return tabPaths[tab] + (query.size ? "?" + query : "");
}

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [navigation, setNavigation] = useState(() => location.href);
  const route = new URL(navigation);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const requestedProject = route.searchParams.get("project");
  const [projectSearch, setProjectSearch] = useState("");
  const term = projectSearch.trim().toLocaleLowerCase();
  const options = projects?.filter(
    (item) =>
      !term ||
      [item.name, item.id, ...item.origins].some((value) =>
        value.toLocaleLowerCase().includes(term),
      ),
  );
  const preferred = me ? savedProject(me.user.id) : null;
  const project = requestedProject
    ? projects?.find((item) => item.id === requestedProject)
    : (projects?.find((item) => item.id === preferred) ?? projects?.[0]);
  const projectId = project?.id ?? "";
  const missingProject = Boolean(requestedProject && !project);
  const canEditGroups = Boolean(
    me?.user.owner || projects?.some(({ role }) => role === "owner"),
  );
  const hasProjectPeople = Boolean(project && project.role !== "guest");
  const requestedTab = currentTab(route.pathname) ?? "threads";
  const tab =
    requestedTab === "accounts" && !me?.user.owner ? "threads" : requestedTab;
  const loadProjects = useCallback(async (signal?: AbortSignal) => {
    const rows = await request("/projects", z.array(projectSchema), { signal });
    if (!signal?.aborted) setProjects(rows);
  }, []);
  const userId = me?.user.id;
  useEffect(() => {
    if (!userId || !projectId) return;
    try {
      localStorage.setItem("notemora.project." + userId, projectId);
    } catch {
      // Переключение работает и при запрещённом локальном хранилище.
    }
  }, [userId, projectId]);
  function openTab(
    next: Tab,
    id = projectId,
    filters?: Record<string, string>,
  ) {
    const path = tabLink(next, id, filters);
    if (location.pathname + location.search !== path)
      history.pushState(null, "", path);
    setNavigation(location.href);
    if (projects) setError("");
  }
  useEffect(() => {
    function restoreTab() {
      setNavigation(location.href);
    }
    addEventListener("popstate", restoreTab);
    return () => removeEventListener("popstate", restoreTab);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void request("/auth/me", meSchema, { signal: controller.signal })
      .then((value) => {
        setCsrf(value.csrfToken);
        setMe(value);
      })
      .catch((error) => {
        if (
          !controller.signal.aborted &&
          !(error instanceof ApiError && error.status === 401)
        )
          setError(message(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!me || !currentTab()) return;
    const controller = new AbortController();
    void loadProjects(controller.signal).catch((failure) => {
      if (!controller.signal.aborted) setError(message(failure));
    });
    return () => controller.abort();
  }, [me, loadProjects]);
  useEffect(() => {
    document.title =
      me && currentTab()
        ? `${labels[tab]} · Notemora`
        : "Notemora — обсуждения интерфейсов";
  }, [me, tab]);
  if (loading)
    return (
      <main className="loading-page" role="status">
        Загружаем Notemora…
      </main>
    );
  if (!me || location.pathname === "/activate")
    return (
      <>
        {error && (
          <div className="connection-error" role="alert">
            {error}
          </div>
        )}
        <SignIn complete={setMe} />
      </>
    );
  if (location.pathname === "/authorize")
    return <AuthorizeWidget me={me} signedOut={() => setMe(null)} />;
  const hosted = /^\/sites\/([0-9a-f-]{36})(\/.*)?$/i.exec(location.pathname);
  if (hosted?.[1])
    return (
      <Suspense
        fallback={
          <main className="loading-page" role="status">
            Загружаем сайт…
          </main>
        }
      >
        <SiteViewer
          key={hosted[1]}
          siteId={hosted[1]}
          target={(hosted[2] ?? "/") + location.search + location.hash}
        />
      </Suspense>
    );

  async function logout() {
    try {
      await request("/auth/logout", z.undefined(), { method: "POST" });
    } catch (failure) {
      if (!(failure instanceof ApiError && failure.status === 401)) {
        setError(message(failure));
        return;
      }
    }
    setMe(null);
    setProjects(null);
    setProjectSearch("");
    setCsrf("");
  }
  const scope =
    requestedProject && requestedProject !== projectId ? "" : route.search;
  const settings = !["threads", "work", "sites", "tokens"].includes(tab);
  const localTabs: Tab[] = hasProjectPeople
    ? ["projects", "people"]
    : ["projects"];
  const globalTabs: Tab[] = [];
  if (canEditGroups) globalTabs.push("groups");
  if (me.user.owner) globalTabs.push("accounts");
  function navItem(
    key: Tab,
    label = labels[key],
    active = tab === key,
    icon?: "agent" | "settings" | "work" | "threads" | "sites",
  ) {
    return (
      <a
        key={key}
        title={icon ? label : undefined}
        className={active ? "nav-item active" : "nav-item"}
        href={tabLink(key, projectId)}
        aria-current={active ? "page" : undefined}
        onClick={(event) => {
          if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
            return;
          event.preventDefault();
          openTab(key);
        }}
      >
        {icon && <Icon name={icon} />}
        <span>{label}</span>
      </a>
    );
  }
  const noProject = <p className="workspace-empty">Нет доступных проектов.</p>;
  return (
    <div className="app-layout">
      <a className="skip-link" href="#main-content">
        К содержимому
      </a>
      <aside className="sidebar">
        <a className="brand" href="/" translate="no">
          <span className="brand-mark">n</span>Notemora
        </a>
        {projects && projects.length > 5 && (
          <input
            className="project-search"
            type="search"
            aria-label="Поиск проектов"
            placeholder="Название, ID или адрес"
            value={projectSearch}
            onChange={(event) => setProjectSearch(event.target.value)}
          />
        )}
        <div className="project-switch">
          {projects && projects.length > 0 && (
            <label className="workspace-project">
              Проект
              <select
                value={projectId}
                onChange={(event) => {
                  setProjectSearch("");
                  openTab(tab, event.target.value);
                }}
              >
                {missingProject && (
                  <option value="" disabled>
                    Выберите проект
                  </option>
                )}
                {project && !options?.includes(project) && (
                  <option value={project.id}>{project.name}</option>
                )}
                {options?.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
              {term && !options?.length && (
                <span role="status">Проекты не найдены</span>
              )}
            </label>
          )}
          {me.user.owner && (
            <button
              type="button"
              className="add-project"
              aria-label="Создать проект"
              title="Создать проект"
              onClick={() => openTab("projects", projectId, { create: "1" })}
            >
              <Icon name="add" />
            </button>
          )}
        </div>
        <nav aria-label="Разделы">
          {navItem("threads", undefined, undefined, "threads")}
          {navItem("work", undefined, undefined, "work")}
          {navItem("sites", undefined, undefined, "sites")}
        </nav>
        <div className="sidebar-footer">
          <div className="account-links">
            {navItem("projects", "Настройки", settings, "settings")}
            {navItem("tokens", undefined, undefined, "agent")}
          </div>
          <div className="account-line">
            <div className="account-info">
              <strong title={me.user.name}>{me.user.name}</strong>
              <span title={me.user.email}>{me.user.email}</span>
            </div>
            <button
              className="icon-button"
              aria-label="Выйти"
              title="Выйти"
              onClick={() => void logout()}
            >
              <Icon name="exit" />
            </button>
          </div>
        </div>
      </aside>
      <main className="workspace" id="main-content" tabIndex={-1}>
        <header className="page-header">
          <div>
            <h1>{labels[tab]}</h1>
          </div>
        </header>
        {settings && (
          <nav aria-label="Настройки" className="settings-tabs">
            <div>
              <span>Проект</span>
              {localTabs.map((key) =>
                navItem(key, key === "projects" ? "Общие" : labels[key]),
              )}
            </div>
            <div>
              <span>Личные</span>
              {navItem("appearance")}
            </div>
            {globalTabs.length > 0 && (
              <div>
                <span>Платформа</span>
                {globalTabs.map((key) => navItem(key))}
              </div>
            )}
          </nav>
        )}
        {error && <Notice>{error}</Notice>}
        {error && !projects && (
          <button
            onClick={() => {
              setError("");
              void loadProjects().catch((failure) =>
                setError(message(failure)),
              );
            }}
          >
            Повторить загрузку
          </button>
        )}
        <Suspense fallback={<p role="status">Загружаем раздел…</p>}>
          {!projects ? (
            !error && <p role="status">Загружаем проекты…</p>
          ) : missingProject ? (
            <div className="workspace-empty">
              <h2>Проект недоступен</h2>
              <button onClick={() => openTab("projects", "")}>
                Открыть проекты
              </button>
            </div>
          ) : (
            <>
              {tab === "threads" &&
                (project ? (
                  <Discussions
                    key={projectId + scope}
                    project={project}
                    filters={scope}
                    userId={me.user.id}
                  />
                ) : (
                  noProject
                ))}
              {tab === "work" && (
                <MyWork key={projectId} projectId={projectId} />
              )}
              {tab === "sites" &&
                (project ? (
                  <Sites
                    key={project.id}
                    project={project}
                    user={me.user}
                    discuss={(site) =>
                      openTab("threads", site.projectId, {
                        source: "site",
                        site: site.id,
                      })
                    }
                  />
                ) : (
                  noProject
                ))}
              {tab === "projects" && (
                <Projects
                  key={projectId + String(route.searchParams.get("create"))}
                  creating={route.searchParams.has("create") && me.user.owner}
                  finishCreate={() => {
                    history.replaceState(
                      null,
                      "",
                      tabLink("projects", projectId),
                    );
                    setNavigation(location.href);
                  }}
                  project={project}
                  owner={me.user.owner}
                  reload={loadProjects}
                  onRemoved={() => {
                    setProjects(
                      (rows) =>
                        rows?.filter((row) => row.id !== projectId) ?? null,
                    );
                    if (location.href === navigation) {
                      history.replaceState(null, "", tabLink("projects", ""));
                      setNavigation(location.href);
                      setProjectSearch("");
                    }
                  }}
                  selectProject={(id) => openTab("projects", id)}

                  openGroups={() => openTab("groups")}
                />
              )}
              {tab === "people" &&
                (project && hasProjectPeople ? (
                  <ProjectPeople
                    key={project.id}
                    project={project}
                    currentUser={me.user}
                    inviteLink={
                      me.user.owner
                        ? tabLink("accounts", project.id, { invite: "1" })
                        : undefined
                    }
                  />
                ) : project ? (
                  <p className="workspace-empty">
                    Список доступен команде проекта.
                  </p>
                ) : (
                  noProject
                ))}
              {tab === "groups" &&
                (canEditGroups ? (
                  <Groups />
                ) : (
                  <p className="workspace-empty">
                    Нужны права администратора проекта.
                  </p>
                ))}
              {tab === "accounts" && me.user.owner && (
                <Accounts
                  key={route.searchParams.get("invite") ?? ""}
                  project={project}
                  inviteOnOpen={route.searchParams.get("invite") === "1"}
                  currentUserId={me.user.id}
                />
              )}
              {tab === "appearance" && (
                <>
                  <Appearance />
                  <Sessions />
                </>
              )}
              {tab === "tokens" && <Tokens projects={projects} />}
            </>
          )}
        </Suspense>
      </main>
    </div>
  );
}
