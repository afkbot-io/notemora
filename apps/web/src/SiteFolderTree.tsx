import { useId, useState } from "react";
import type { DragEvent, ReactNode } from "react";
import type { SiteFolder } from "./api";

export type SiteLocation = string | null;
export const allSites = "all";
export type SiteDrag = { type: "site" | "folder"; id: string };
const dragKind = "application/x-notemora-catalog";

export function folderTrail(
  id: SiteLocation,
  folders: ReadonlyMap<string, SiteFolder>,
): SiteFolder[] {
  const trail: SiteFolder[] = [];
  const seen = new Set<string>();
  let folder = id && folders.get(id);
  while (folder && !seen.has(folder.id)) {
    seen.add(folder.id);
    trail.push(folder);
    folder = folder.parentId && folders.get(folder.parentId);
  }
  return trail.reverse();
}

export function startSiteDrag(event: DragEvent, drag: SiteDrag) {
  event.dataTransfer.setData(dragKind, drag.id);
  event.dataTransfer.effectAllowed = "move";
}

export function FolderIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      aria-hidden="true"
    >
      <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
    </svg>
  );
}

export function SiteFolderTree({
  folders,
  selected,
  onSelect,
  counts,
  dragged,
  setDragged,
  canDrop,
  manageable,
  onDrop,
}: {
  folders: ReadonlyMap<string, SiteFolder>;
  selected: SiteLocation;
  onSelect: (id: SiteLocation) => void;
  counts: ReadonlyMap<SiteLocation, number>;
  dragged?: SiteDrag;
  setDragged: (drag?: SiteDrag) => void;
  canDrop: (drag: SiteDrag, id: SiteLocation) => boolean;
  manageable: boolean;
  onDrop: (drag: SiteDrag, id: SiteLocation) => void;
}) {
  const [query, setQuery] = useState("");
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const contentId = useId();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [over, setOver] = useState<SiteLocation>();
  const children = new Map<SiteLocation, SiteFolder[]>();
  for (const folder of folders.values()) {
    const siblings = children.get(folder.parentId);
    if (siblings) siblings.push(folder);
    else children.set(folder.parentId, [folder]);
  }
  const normalized = query.trim().toLocaleLowerCase();

  function row(
    id: SiteLocation,
    title: string,
    depth: number,
    icon?: ReactNode,
    expandable?: boolean,
  ) {
    const isOpen = id !== null && !collapsed.has(id);
    return (
      <div
        className={
          "site-folder-row" + (dragged && over === id ? " drop-target" : "")
        }
        style={{ paddingInlineStart: Math.min(depth, 5) * 12 }}
        onDragOver={(event) => {
          if (
            !dragged ||
            !event.dataTransfer.types.includes(dragKind) ||
            !canDrop(dragged, id)
          )
            return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setOver(id);
        }}
        onDragLeave={(event) => {
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          )
            setOver(undefined);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setOver(undefined);
          if (
            dragged &&
            event.dataTransfer.getData(dragKind) === dragged.id &&
            canDrop(dragged, id)
          )
            onDrop(dragged, id);
          setDragged(undefined);
        }}
      >
        {expandable && id ? (
          <button
            className="site-folder-toggle"
            aria-label={(isOpen ? "Свернуть " : "Развернуть ") + title}
            aria-expanded={isOpen}
            onClick={() =>
              setCollapsed((state) => {
                const next = new Set(state);
                if (isOpen) next.add(id);
                else next.delete(id);
                return next;
              })
            }
          >
            {isOpen ? "▾" : "▸"}
          </button>
        ) : (
          <span className="site-folder-spacer" />
        )}
        <button
          className="site-folder-select"
          aria-current={id === selected ? "page" : undefined}
          title={title}
          draggable={Boolean(manageable && id && id !== allSites)}
          onDragStart={(event) => {
            if (!id || id === allSites) return;
            const drag: SiteDrag = { type: "folder", id };
            setOver(undefined);
            setDragged(drag);
            startSiteDrag(event, drag);
          }}
          onDragEnd={() => {
            setOver(undefined);
            setDragged(undefined);
          }}
          onClick={() => {
            const ancestors = new Set(
              folderTrail(id, folders)
                .slice(0, -1)
                .map((part) => part.id),
            );
            if (ancestors.size)
              setCollapsed(
                (state) =>
                  new Set([...state].filter((item) => !ancestors.has(item))),
              );
            onSelect(id);
            setMobileExpanded(false);
          }}
        >
          {icon}
          <span>{title}</span>
          <small aria-hidden="true">{counts.get(id) ?? 0}</small>
        </button>
      </div>
    );
  }
  function branch(parent: SiteLocation, depth: number) {
    return children.get(parent)?.map((folder) => {
      const expandable = children.has(folder.id);
      return (
        <li key={folder.id}>
          {row(folder.id, folder.name, depth, <FolderIcon />, expandable)}
          {expandable && !collapsed.has(folder.id) && (
            <ul>{branch(folder.id, depth + 1)}</ul>
          )}
        </li>
      );
    });
  }
  const matches = normalized
    ? [...folders.values()].flatMap((folder) => {
        const path = folderTrail(folder.id, folders)
          .map((part) => part.name)
          .join(" / ");
        return path.toLocaleLowerCase().includes(normalized)
          ? [{ folder, path }]
          : [];
      })
    : [];
  return (
    <nav className="site-folders" aria-label="Папки сайтов">
      <h2 className="site-folders-heading">Папки</h2>
      <button
        type="button"
        className="site-folders-mobile-toggle"
        aria-expanded={mobileExpanded}
        aria-controls={contentId}
        onClick={() => setMobileExpanded((open) => !open)}
      >
        <FolderIcon />
        Папки
        <span aria-hidden="true">{mobileExpanded ? "▴" : "▾"}</span>
      </button>
      <div
        id={contentId}
        className="site-folder-content"
        data-mobile-expanded={mobileExpanded}
      >
        {row(allSites, "Все сайты", 0)}
        {row(null, "Без папки", 0)}
        {folders.size > 0 && (
          <input
            className="site-folder-search"
            type="search"
            aria-label="Найти папку"
            placeholder="Найти папку"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        )}
        <ul className="site-folder-list" aria-label="Дерево папок">
          {normalized
            ? matches.map(({ folder, path }) => (
                <li key={folder.id}>
                  {row(folder.id, path, 0, <FolderIcon />)}
                </li>
              ))
            : branch(null, 0)}
        </ul>
        {normalized && !matches.length && (
          <p className="muted small">Папки не найдены</p>
        )}
      </div>
    </nav>
  );
}
