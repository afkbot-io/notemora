import { useSiteFilters } from "./useSiteFilters";
import { maxArchiveMiB as defaultArchiveMiB } from "./site-limits";
import { Icon } from "./Icon";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod/mini";
import {
  canManageProject,
  message,
  request,
  siteFolderSchema,
  siteSchema,
} from "./api";
import type { Project, Site, SiteFolder, SiteOwner } from "./api";
import { allSites, folderTrail, SiteFolderTree } from "./SiteFolderTree";
import type { SiteDrag, SiteLocation } from "./SiteFolderTree";
import { Empty, Notice } from "./ui";
import { SiteCard } from "./SiteCard";
import { ActionMenu } from "./ActionMenu";
import { CatalogDialog } from "./SiteCatalogDialog";
import type { CatalogTask } from "./SiteCatalogDialog";

type Catalog = { sites: Site[]; folders: SiteFolder[] };

export function Sites({
  project,
  user,
  discuss,
}: {
  project: Project;
  user: SiteOwner;
  discuss: (site: Site) => void;
}) {
  const maxArchiveMiB = project.siteQuotas?.maxArchiveMiB ?? defaultArchiveMiB;
  const base = `/v1/projects/${project.id}`;
  const sitePath = base + "/sites";
  const folderPath = base + "/site-folders";
  const manageable = canManageProject(project.role);
  const [catalog, setCatalog] = useState<Catalog>();
  const [reload, setReload] = useState(0);
  const catalogRevision = useRef(0);
  const [preview, setPreview] = useState<string>();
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

  const {
    folders,
    sites,
    selectedFolder,
    selected,
    breadcrumbs,
    owners,
    counts,
    query,
    activeOwner,
    visible,
    setPicked,
    search,
    setSearch,
    visibility,
    setVisibility,
    setOwnerFilter,
  } = useSiteFilters(catalog);
  const autoPreview = visible.length <= 3;
  function open(next: CatalogTask) {
    setFeedback("");
    setError("");
    setTask(next);
  }
  function changeCatalog(change: (data: Catalog) => Catalog) {
    catalogRevision.current++;
    setCatalog((data) => data && change(data));
  }
  function saveSite(site: Site) {
    changeCatalog((data) => ({
      ...data,
      sites: [site, ...data.sites.filter((row) => row.id !== site.id)],
    }));
  }
  function saveFolder(folder: SiteFolder) {
    changeCatalog((data) => ({
      ...data,
      folders: [folder, ...data.folders.filter((row) => row.id !== folder.id)],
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
  function publish(
    data: FormData,
    destination: string | null,
    existing?: Site,
  ) {
    const file = data.get("file");
    if (
      !(file instanceof File) ||
      !file.name.toLowerCase().endsWith(".zip") ||
      !file.size
    ) {
      setError("Выберите непустой ZIP-архив готового сайта.");
      return;
    }
    if (file.size > maxArchiveMiB * 1024 * 1024) {
      setError(`Архив должен быть не больше ${maxArchiveMiB} МиБ.`);
      return;
    }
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
        );
        if (!existing)
          setPicked(destination ?? (selected === allSites ? allSites : null));
        setSearch("");
        setOwnerFilter("");
      },
      existing ? "Версия обновлена. Ссылка сохранена." : "Сайт опубликован.",
    );
  }

  function patchSite(
    site: Site,
    body:
      | { public: boolean }
      | { durationDays: number }
      | { ownerId: string | null },
    notice: string,
  ) {
    return mutate(async () => {
      saveSite(
        await request(sitePath + "/" + site.id, siteSchema, {
          method: "PATCH",
          body,
        }),
      );
    }, notice);
  }
  function saveFolderName(
    name: FormDataEntryValue | null,
    destination: string | null,
    existing?: SiteFolder,
  ) {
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
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!task) return;
    const data = new FormData(event.currentTarget);
    const destination = String(data.get("folder") ?? "") || null;
    if (task.kind === "publish") {
      publish(data, destination, task.site);
    } else if (task.kind === "new-folder" || task.kind === "rename-folder") {
      saveFolderName(
        data.get("name"),
        destination,
        task.kind === "rename-folder" ? task.folder : undefined,
      );
    } else if (task.kind === "move-folder") {
      void move({ type: "folder", id: task.folder.id }, destination);
    } else if (task.kind === "move-site") {
      void move({ type: "site", id: task.site.id }, destination);
    } else if (task.kind === "share") {
      void patchSite(
        task.site,
        { public: !task.site.publicUrl },
        task.site.publicUrl
          ? "Публичная ссылка отключена."
          : "Публичная ссылка включена. Скопируйте её на карточке.",
      );
    } else if (task.kind === "duration") {
      void patchSite(
        task.site,
        { durationDays: Number(data.get("durationDays")) },
        "Срок публикации изменён.",
      );
    } else if (task.kind === "owner") {
      const ownerId = String(data.get("owner") ?? "") || null;
      if (ownerId === (task.site.owner?.id ?? null)) {
        setTask(undefined);
        return;
      }
      void patchSite(task.site, { ownerId }, "Владелец обновлён.");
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
      <p className="busy" role="status">
        Загружаем сайты…
      </p>
    );

  return (
    <div className="site-catalog" aria-busy={busy}>
      <SiteFolderTree
        actions={
          manageable && (
            <div className="folder-actions">
              <button
                disabled={busy}
                onClick={() => open({ kind: "new-folder" })}
              >
                <Icon name="add" />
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
            </div>
          )
        }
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
                className="primary"
                disabled={busy}
                onClick={() => open({ kind: "publish" })}
              >
                Опубликовать ZIP
              </button>
            </div>
          )}
        </header>
        {sites.length > 0 && (
          <div className="site-filters">
            <label>
              Поиск
              <input
                placeholder="Сайт, автор или владелец"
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
            <label>
              Доступ
              <select
                value={visibility}
                onChange={(event) => setVisibility(event.target.value)}
              >
                <option value="">Любой доступ</option>
                <option value="private">Приватные</option>
                <option value="public">Публичные</option>
              </select>
            </label>
          </div>
        )}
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
                <SiteCard
                  key={site.id}
                  site={site}
                  active={autoPreview || preview === site.id}
                  onPreview={() => setPreview(site.id)}
                  location={location}
                  manageable={manageable}
                  busy={busy}
                  discuss={discuss}
                  open={open}
                  setDragged={setDragged}
                  setFeedback={setFeedback}
                  setError={setError}
                />
              );
            })}
          </ul>
        ) : (
          <Empty
            title={
              query || activeOwner || visibility
                ? "Сайты не найдены"
                : selected === allSites
                  ? "Нет опубликованных сайтов"
                  : "В этой папке нет сайтов"
            }
          >
            {(query || activeOwner || visibility) && (
              <button
                onClick={() => {
                  setSearch("");
                  setOwnerFilter("");
                  setVisibility("");
                }}
              >
                Сбросить фильтры
              </button>
            )}
          </Empty>
        )}
      </section>
      {task && (
        <CatalogDialog
          maxArchiveMiB={maxArchiveMiB}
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
