import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { z } from "zod";
import {
  canManageProject,
  date,
  message,
  request,
  siteFolderSchema,
  siteSchema,
} from "./api";
import type { Project, Site, SiteFolder, SiteOwner } from "./api";
import {
  allSites,
  FolderIcon,
  folderTrail,
  SiteFolderTree,
  startSiteDrag,
} from "./SiteFolderTree";
import type { SiteDrag, SiteLocation } from "./SiteFolderTree";
import { Empty, Notice } from "./ui";
import { CatalogDialog } from "./SiteCatalogDialog";
import type { CatalogTask } from "./SiteCatalogDialog";

type Catalog = { sites: Site[]; folders: SiteFolder[] };

export function Sites({
  projects,
  initialProject,
  user,
  discuss,
}: {
  projects: Project[];
  initialProject: string;
  user: SiteOwner;
  discuss: (site: Site) => void;
}) {
  const [picked, setPicked] = useState(initialProject);
  const project = projects.find((item) => item.id === picked) ?? projects[0];
  if (!project) return <Empty title="Нет доступных проектов" />;

  return (
    <>
      <label className="site-project">
        Проект
        <select
          value={project.id}
          onChange={(event) => setPicked(event.target.value)}
        >
          {projects.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      <SiteCatalog
        key={project.id}
        project={project}
        user={user}
        discuss={discuss}
      />
    </>
  );
}

function SiteCatalog({
  project,
  user,
  discuss,
}: {
  project: Project;
  user: SiteOwner;
  discuss: (site: Site) => void;
}) {
  const base = `/v1/projects/${project.id}`;
  const sitePath = base + "/sites";
  const folderPath = base + "/site-folders";
  const manageable = canManageProject(project.role);
  const [catalog, setCatalog] = useState<Catalog>();
  const [reload, setReload] = useState(0);
  const catalogRevision = useRef(0);
  const [picked, setPicked] = useState<SiteLocation>(allSites);
  const [search, setSearch] = useState("");
  const [ownerFilter, setOwnerFilter] = useState("");
  const [task, setTask] = useState<CatalogTask>();
  const [dragged, setDragged] = useState<SiteDrag>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const revision = catalogRevision.current;
    const isCurrent = () =>
      !controller.signal.aborted && revision === catalogRevision.current;
    const options = { signal: controller.signal };
    void Promise.all([
      request(sitePath, z.array(siteSchema), options),
      request(folderPath, z.array(siteFolderSchema), options),
    ])
      .then(([sites, folders]) => {
        if (isCurrent()) setCatalog({ sites, folders });
      })
      .catch((failure) => {
        if (isCurrent()) setError(message(failure));
      });
    return () => controller.abort();
  }, [sitePath, folderPath, reload]);

  const folders = useMemo(
    () =>
      new Map(
        [...(catalog?.folders ?? [])]
          .sort((a, b) => a.name.localeCompare(b.name, "ru"))
          .map((folder) => [folder.id, folder]),
      ),
    [catalog?.folders],
  );
  const sites = catalog?.sites ?? [];
  const selectedFolder = picked ? folders.get(picked) : undefined;
  const selected =
    picked === allSites ? allSites : (selectedFolder?.id ?? null);
  const breadcrumbs = folderTrail(selectedFolder?.id ?? null, folders);
  const owners = new Map<string, SiteOwner>();
  const counts = new Map<SiteLocation, number>([[allSites, sites.length]]);
  for (const site of sites) {
    if (site.owner) owners.set(site.owner.id, site.owner);
    const location =
      site.folderId && folders.has(site.folderId) ? site.folderId : null;
    counts.set(location, (counts.get(location) ?? 0) + 1);
  }
  const query = search.trim().toLocaleLowerCase();
  const activeOwner =
    ownerFilter === "none" || owners.has(ownerFilter) ? ownerFilter : "";
  const visible = sites.filter(
    (site) =>
      (selected === allSites ||
        selected === site.folderId ||
        (selected === null && !folders.has(site.folderId ?? ""))) &&
      (!activeOwner ||
        (activeOwner === "none"
          ? !site.owner
          : site.owner?.id === activeOwner)) &&
      site.name.toLocaleLowerCase().includes(query),
  );

  function open(next: CatalogTask) {
    setFeedback("");
    setError("");
    setTask(next);
  }
  function changeCatalog(change: (data: Catalog) => Catalog) {
    catalogRevision.current++;
    setCatalog((data) => data && change(data));
  }
  function saveSite(site: Site, atTop = false) {
    changeCatalog((data) => ({
      ...data,
      sites: atTop
        ? [site, ...data.sites.filter((row) => row.id !== site.id)]
        : data.sites.map((row) => (row.id === site.id ? site : row)),
    }));
  }
  function saveFolder(folder: SiteFolder) {
    changeCatalog((data) => ({
      ...data,
      folders: [...data.folders.filter((row) => row.id !== folder.id), folder],
    }));
  }
  async function mutate(action: () => Promise<void>, notice: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      await action();
      setTask(undefined);
      setFeedback(notice);
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }
  function canDrop(drag: SiteDrag, target: SiteLocation) {
    if (
      !manageable ||
      busy ||
      target === allSites ||
      (target && !folders.has(target))
    )
      return false;
    if (drag.type === "site")
      return sites.some(
        (site) => site.id === drag.id && site.folderId !== target,
      );
    const folder = folders.get(drag.id);
    return Boolean(
      folder &&
      folder.parentId !== target &&
      !folderTrail(target, folders).some((item) => item.id === drag.id),
    );
  }
  async function move(drag: SiteDrag, target: SiteLocation) {
    await mutate(
      async () => {
        if (drag.type === "folder") {
          saveFolder(
            await request(`${folderPath}/${drag.id}`, siteFolderSchema, {
              method: "PATCH",
              body: { parentId: target },
            }),
          );
          setReload((value) => value + 1);
        } else {
          saveSite(
            await request(`${sitePath}/${drag.id}`, siteSchema, {
              method: "PATCH",
              body: { folderId: target },
            }),
          );
        }
      },
      drag.type === "folder" ? "Папка перемещена." : "Сайт перемещён.",
    );
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!task) return;
    const data = new FormData(event.currentTarget);
    const destination = String(data.get("folder") ?? "") || null;
    if (task.kind === "publish") {
      const file = data.get("file");
      if (
        !(file instanceof File) ||
        !file.name.toLowerCase().endsWith(".zip") ||
        !file.size
      ) {
        setError("Выберите непустой ZIP-архив готового сайта.");
        return;
      }
      if (file.size > 8 * 1024 * 1024) {
        setError("Архив должен быть не больше 8 МиБ.");
        return;
      }
      const existing = task.site;
      data.delete("folder");
      if (!existing && destination) data.set("folderId", destination);
      data.set("spa", data.has("spa") ? "true" : "false");
      void mutate(
        async () => {
          saveSite(
            await request(
              existing ? `${sitePath}/${existing.id}` : sitePath,
              siteSchema,
              {
                method: existing ? "PUT" : "POST",
                body: data,
              },
            ),
            true,
          );
          if (!existing)
            setPicked(destination ?? (selected === allSites ? allSites : null));
          setSearch("");
          setOwnerFilter("");
        },
        existing ? "Версия обновлена. Ссылка сохранена." : "Сайт опубликован.",
      );
    } else if (task.kind === "new-folder" || task.kind === "rename-folder") {
      const existing = task.kind === "rename-folder" ? task.folder : undefined;
      const name = data.get("name");
      void mutate(
        async () => {
          const folder = await request(
            existing ? `${folderPath}/${existing.id}` : folderPath,
            siteFolderSchema,
            {
              method: existing ? "PATCH" : "POST",
              body: existing ? { name } : { name, parentId: destination },
            },
          );
          saveFolder(folder);
          if (!existing) setPicked(folder.id);
        },
        existing ? "Папка переименована." : "Папка создана.",
      );
    } else if (task.kind === "move-folder") {
      void move({ type: "folder", id: task.folder.id }, destination);
    } else if (task.kind === "move-site") {
      void move({ type: "site", id: task.site.id }, destination);
    } else if (task.kind === "owner") {
      const ownerId = String(data.get("owner") ?? "") || null;
      if (ownerId === (task.site.owner?.id ?? null)) {
        setTask(undefined);
        return;
      }
      void mutate(async () => {
        saveSite(
          await request(`${sitePath}/${task.site.id}`, siteSchema, {
            method: "PATCH",
            body: { ownerId },
          }),
        );
      }, "Владелец обновлён.");
    } else if (task.kind === "unpublish") {
      void mutate(async () => {
        await request(`${sitePath}/${task.site.id}`, z.undefined(), {
          method: "DELETE",
        });
        changeCatalog((state) => ({
          ...state,
          sites: state.sites.filter((site) => site.id !== task.site.id),
        }));
      }, "Ссылка закрыта.");
    } else if (task.kind === "remove-folder") {
      const { id, parentId } = task.folder;
      void mutate(async () => {
        await request(`${folderPath}/${id}`, z.undefined(), {
          method: "DELETE",
        });
        changeCatalog((state) => ({
          folders: state.folders
            .filter((child) => child.id !== id)
            .map((child) =>
              child.parentId === id ? { ...child, parentId } : child,
            ),
          sites: state.sites.map((site) =>
            site.folderId === id ? { ...site, folderId: parentId } : site,
          ),
        }));
        setPicked(parentId ?? allSites);
        setReload((value) => value + 1);
      }, "Папка удалена. Сайты и подпапки перенесены.");
    }
  }

  if (!catalog)
    return error ? (
      <>
        <Notice>{error}</Notice>
        <button
          onClick={() => {
            setError("");
            setReload((value) => value + 1);
          }}
        >
          Повторить
        </button>
      </>
    ) : (
      <p role="status">Загружаем сайты…</p>
    );

  return (
    <div className="site-catalog" aria-busy={busy}>
      <SiteFolderTree
        folders={folders}
        selected={selected}
        onSelect={setPicked}
        counts={counts}
        dragged={dragged}
        setDragged={setDragged}
        canDrop={canDrop}
        manageable={manageable && !busy}
        onDrop={(drag, target) => void move(drag, target)}
      />
      <section className="site-directory" aria-label="Список сайтов">
        <header className="site-directory-header">
          <div className="site-location">
            {selectedFolder && (
              <nav className="site-breadcrumbs" aria-label="Путь к папке">
                <button className="link" onClick={() => setPicked(allSites)}>
                  Все сайты
                </button>
                <span aria-hidden="true">/</span>
                {breadcrumbs.slice(0, -1).map((folder) => (
                  <span className="site-breadcrumb" key={folder.id}>
                    <button
                      className="link"
                      onClick={() => setPicked(folder.id)}
                    >
                      {folder.name}
                    </button>
                    <span aria-hidden="true">/</span>
                  </span>
                ))}
              </nav>
            )}
            <h2>
              {selectedFolder?.name ??
                (selected === null ? "Без папки" : "Все сайты")}
            </h2>
          </div>
          {manageable && (
            <div className="site-actions">
              <button
                disabled={busy}
                onClick={() => open({ kind: "new-folder" })}
              >
                <FolderIcon />
                {selectedFolder ? "Новая подпапка" : "Новая папка"}
              </button>
              {selectedFolder && (
                <ActionMenu
                  label={"Действия с папкой «" + selectedFolder.name + "»"}
                >
                  <button
                    onClick={() =>
                      open({ kind: "rename-folder", folder: selectedFolder })
                    }
                  >
                    Переименовать
                  </button>
                  <button
                    onClick={() =>
                      open({ kind: "move-folder", folder: selectedFolder })
                    }
                  >
                    Переместить папку
                  </button>
                  <button
                    className="danger"
                    onClick={() =>
                      open({ kind: "remove-folder", folder: selectedFolder })
                    }
                  >
                    Удалить папку
                  </button>
                </ActionMenu>
              )}
              <button
                className="primary"
                disabled={busy}
                onClick={() => open({ kind: "publish" })}
              >
                Опубликовать ZIP
              </button>
            </div>
          )}
        </header>
        <div className="site-filters">
          <label>
            Поиск по названию
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <label>
            Владелец
            <select
              value={activeOwner}
              onChange={(event) => setOwnerFilter(event.target.value)}
            >
              <option value="">Все владельцы</option>
              <option value="none">Без владельца</option>
              {[...owners.values()]
                .sort((a, b) => a.name.localeCompare(b.name, "ru"))
                .map((owner) => (
                  <option key={owner.id} value={owner.id}>
                    {owner.name}
                  </option>
                ))}
            </select>
          </label>
        </div>
        {feedback && (
          <p className="site-feedback" role="status">
            {feedback}
          </p>
        )}
        {error && !task && <Notice>{error}</Notice>}
        {visible.length ? (
          <ul className="sites-list" aria-label="Опубликованные сайты">
            {visible.map((site) => {
              const location =
                selected === allSites &&
                folderTrail(site.folderId, folders)
                  .map((part) => part.name)
                  .join(" / ");
              return (
                <li className="site-row" key={site.id}>
                  <div
                    className="site-identity"
                    draggable={manageable && !busy}
                    onDragStart={(event) => {
                      if (!manageable || busy) return;
                      const drag: SiteDrag = { type: "site", id: site.id };
                      setDragged(drag);
                      startSiteDrag(event, drag);
                    }}
                    onDragEnd={() => setDragged(undefined)}
                  >
                    {site.url ? (
                      <a
                        className="site-name"
                        href={site.url}
                        target="_blank"
                        rel="noreferrer"
                        draggable={false}
                      >
                        {site.name}
                      </a>
                    ) : (
                      <strong>{site.name}</strong>
                    )}
                    <span className="muted small">
                      Версия {site.version}
                      {location ? " · " + location : ""}
                    </span>
                  </div>
                  <div className="site-owner">
                    <span className="muted small">Владелец</span>
                    {site.owner?.name ?? "Не назначен"}
                  </div>
                  <div className="site-deadline">
                    <span className="muted small">Доступ до</span>
                    <time dateTime={site.expiresAt}>
                      {date(site.expiresAt)}
                    </time>
                  </div>
                  <div className="site-actions">
                    <button onClick={() => discuss(site)}>Обсуждения</button>
                    <ActionMenu label={"Действия с сайтом «" + site.name + "»"}>
                      {site.url && (
                        <button
                          onClick={() => {
                            if (site.url)
                              void navigator.clipboard
                                .writeText(site.url)
                                .then(() => setFeedback("Ссылка скопирована."))
                                .catch((failure) => setError(message(failure)));
                          }}
                        >
                          Копировать ссылку
                        </button>
                      )}
                      {manageable && (
                        <>
                          <button
                            disabled={busy}
                            onClick={() => open({ kind: "publish", site })}
                          >
                            Обновить версию
                          </button>
                          <button
                            disabled={busy}
                            onClick={() => open({ kind: "move-site", site })}
                          >
                            Переместить сайт
                          </button>
                          <button
                            disabled={busy}
                            onClick={() => open({ kind: "owner", site })}
                          >
                            Назначить владельца
                          </button>
                          <button
                            className="danger"
                            disabled={busy}
                            onClick={() => open({ kind: "unpublish", site })}
                          >
                            Снять с публикации
                          </button>
                        </>
                      )}
                    </ActionMenu>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <Empty
            title={
              query || activeOwner
                ? "Сайты не найдены"
                : selected === allSites
                  ? "Нет опубликованных сайтов"
                  : "В этой папке нет сайтов"
            }
          />
        )}
      </section>
      {task && (
        <CatalogDialog
          task={task}
          projectId={project.id}
          user={user}
          folders={folders}
          parent={selectedFolder?.id ?? null}
          busy={busy}
          error={error}
          submit={submit}
          close={() => {
            if (!busy) {
              setTask(undefined);
              setError("");
            }
          }}
        />
      )}
    </div>
  );
}

function ActionMenu({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (!opened) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !ref.current?.contains(event.target))
        setOpened(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [opened]);
  function close() {
    setOpened(false);
    trigger.current?.focus();
  }
  return (
    <div
      ref={ref}
      className="site-menu"
      onKeyDown={(event) => {
        if (event.key === "Escape" && opened) close();
      }}
    >
      <button
        type="button"
        ref={trigger}
        className="site-menu-trigger"
        aria-label={label}
        aria-expanded={opened}
        onClick={() => setOpened((value) => !value)}
      >
        Действия
        <span aria-hidden="true">▾</span>
      </button>
      {opened && (
        <div
          className="site-menu-options"
          onClick={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest("button:enabled")
            )
              close();
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}
