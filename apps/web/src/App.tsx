import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { z } from "zod";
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
const Notifications = lazy(() => import("./Notifications"));
const Sites = lazy(() => import("./Sites").then((m) => ({ default: m.Sites })));
const SiteViewer = lazy(() =>
  import("./SiteViewer").then((m) => ({ default: m.SiteViewer })),
);
type Tab =
  | "threads"
  | "notifications"
  | "sites"
  | "projects"
  | "people"
  | "groups"
  | "accounts"
  | "tokens";
const tabPaths = {
  threads: "/",
  notifications: "/notifications",
  sites: "/sites",
  projects: "/projects",
  people: "/people",
  groups: "/groups",
  accounts: "/accounts",
  tokens: "/tokens",
} satisfies Record<Tab, string>;
const labels: Record<Tab, string> = {
  threads: "Обсуждения",
  notifications: "Уведомления",
  sites: "Сайты",
  projects: "Проекты",
  people: "Участники",
  groups: "Группы",
  accounts: "Аккаунты",
  tokens: "Доступ агенту",
};
const tabs: Tab[] = [
  "threads",
  "notifications",
  "sites",
  "projects",
  "people",
  "groups",
  "accounts",
  "tokens",
];

function currentTab(pathname = location.pathname) {
  const path = pathname.replace(/\/$/, "") || "/";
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
  const preferred = me ? savedProject(me.user.id) : null;
  const project =
    projects?.find((item) => item.id === requestedProject) ??
    projects?.find((item) => item.id === preferred) ??
    projects?.[0];
  const projectId = project?.id ?? "";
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
    setError("");
  }
  useEffect(() => {
    function restoreTab() {
      setNavigation(location.href);
      setError("");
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
    setCsrf("");
  }
  const scope =
    requestedProject && requestedProject !== projectId ? "" : route.search;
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
        {projects && projects.length > 0 && (
          <label className="workspace-project">
            Проект
            <select
              value={projectId}
              onChange={(event) => openTab(tab, event.target.value)}
            >
              {projects.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <nav aria-label="Разделы">
          {tabs
            .filter(
              (key) =>
                (key !== "people" || hasProjectPeople) &&
                (key !== "groups" || canEditGroups) &&
                (key !== "accounts" || me.user.owner),
            )
            .map((key) => (
              <a
                key={key}
                href={tabLink(key, projectId)}
                aria-current={tab === key ? "page" : undefined}
                className={tab === key ? "nav-item active" : "nav-item"}
                onClick={(event) => {
                  if (
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey
                  )
                    return;
                  event.preventDefault();
                  openTab(key);
                }}
              >
                {labels[key]}
              </a>
            ))}
        </nav>
        <div className="sidebar-footer">
          <strong>{me.user.name}</strong>
          <span>{me.user.email}</span>
          <button className="text-button" onClick={() => void logout()}>
            Выйти
          </button>
        </div>
      </aside>
      <main className="workspace" id="main-content" tabIndex={-1}>
        <header className="page-header">
          <div>
            <h1>{labels[tab]}</h1>
          </div>
        </header>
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
          ) : (
            <>
              {tab === "threads" &&
                (project ? (
                  <Discussions
                    key={projectId + scope}
                    project={project}
                    filters={scope}
                  />
                ) : (
                  noProject
                ))}
              {tab === "notifications" &&
                (project ? (
                  <Notifications key={project.id} projectId={project.id} />
                ) : (
                  noProject
                ))}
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
                  key={projectId}
                  project={project}
                  owner={me.user.owner}
                  reload={loadProjects}
                  selectProject={(id) => openTab("projects", id)}
                  openSites={() => openTab("sites")}
                  openPeople={() => openTab("people")}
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
              {tab === "tokens" && <Tokens projects={projects} />}
            </>
          )}
        </Suspense>
      </main>
    </div>
  );
}
