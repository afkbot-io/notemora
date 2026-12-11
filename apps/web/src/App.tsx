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
import type { Site } from "./api";
const Projects = lazy(() =>
  import("./Projects").then((m) => ({ default: m.Projects })),
);
const People = lazy(() =>
  import("./People").then((m) => ({ default: m.People })),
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
  "threads" | "notifications" | "sites" | "projects" | "people" | "tokens";
const tabPaths = {
  threads: "/",
  notifications: "/notifications",
  sites: "/sites",
  projects: "/projects",
  people: "/people",
  tokens: "/tokens",
} satisfies Record<Tab, string>;
const labels: Record<Tab, string> = {
  threads: "Обсуждения",
  notifications: "Уведомления",
  sites: "Сайты",
  projects: "Проекты",
  people: "Участники",
  tokens: "Доступ агенту",
};
const tabs: Tab[] = [
  "threads",
  "notifications",
  "sites",
  "projects",
  "people",
  "tokens",
];

function currentTab() {
  const path = location.pathname.replace(/\/$/, "") || "/";
  return tabs.find((tab) => tabPaths[tab] === path);
}

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedTab, setSelectedTab] = useState<Tab>(
    () => currentTab() ?? "threads",
  );
  const tab =
    selectedTab === "people" && !me?.user.owner ? "threads" : selectedTab;
  const [siteProject, setSiteProject] = useState("");
  const [discussionSite, setDiscussionSite] = useState<Site>();
  const [projects, setProjects] = useState<Project[]>([]);
  const loadProjects = useCallback(async () => {
    setProjects(await request("/projects", z.array(projectSchema)));
  }, []);
  function openTab(tab: Tab) {
    if (location.pathname !== tabPaths[tab])
      history.pushState(null, "", tabPaths[tab]);
    setSelectedTab(tab);
    setError("");
  }
  useEffect(() => {
    function restoreTab() {
      const tab = currentTab();
      if (tab) {
        setSelectedTab(tab);
        setError("");
      }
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
    if (me && currentTab())
      void loadProjects().catch((error) => setError(message(error)));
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
      setMe(null);
      setProjects([]);
      setDiscussionSite(undefined);
      setSiteProject("");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setMe(null);
        setProjects([]);
        setDiscussionSite(undefined);
        setSiteProject("");
        setCsrf("");
      } else setError(message(error));
    }
  }
  return (
    <div className="app-layout">
      <a className="skip-link" href="#main-content">
        К содержимому
      </a>
      <aside className="sidebar">
        <a className="brand" href="/" translate="no">
          <span className="brand-mark">n</span>Notemora
        </a>
        <nav aria-label="Разделы">
          {tabs
            .filter((key) => key !== "people" || me.user.owner)
            .map((key) => (
              <a
                key={key}
                href={tabPaths[key]}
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
        <Suspense fallback={<p role="status">Загружаем раздел…</p>}>
          {tab === "threads" && (
            <Discussions
              projects={projects}
              initialSite={discussionSite}
              openProjects={() => openTab("projects")}
            />
          )}
          {tab === "notifications" && <Notifications />}
          {tab === "sites" && (
            <Sites
              projects={projects}
              user={me.user}
              initialProject={siteProject}
              discuss={(site) => {
                setDiscussionSite(site);
                openTab("threads");
              }}
            />
          )}
          {tab === "projects" && (
            <Projects
              projects={projects}
              userId={me.user.id}
              owner={me.user.owner}
              reload={loadProjects}
              openSites={(projectId) => {
                setSiteProject(projectId);
                openTab("sites");
              }}
            />
          )}
          {tab === "people" && me.user.owner && (
            <People projects={projects} currentUserId={me.user.id} />
          )}
          {tab === "tokens" && <Tokens projects={projects} />}
        </Suspense>
      </main>
    </div>
  );
}
