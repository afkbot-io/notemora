import { useMemo, useState } from "react";
import type { Site, SiteOwner, SiteFolder } from "./api";
import { allSites, folderTrail } from "./SiteFolderTree";
import type { SiteLocation } from "./SiteFolderTree";

/** Вычисляет видимую часть каталога без изменения исходного порядка обновления. */
export function useSiteFilters(catalog?: {
  sites: Site[];
  folders: SiteFolder[];
}) {
  const [picked, setPicked] = useState<SiteLocation>(allSites);
  const [search, setSearch] = useState("");
  const [visibility, setVisibility] = useState("");
  const [ownerFilter, setOwnerFilter] = useState("");
  const folders = useMemo(
    () =>
      new Map(
        [...(catalog?.folders ?? [])].map((folder) => [folder.id, folder]),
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
      (!visibility || (visibility === "public") === Boolean(site.publicUrl)) &&
      (selected === allSites ||
        selected === site.folderId ||
        (selected === null && !folders.has(site.folderId ?? ""))) &&
      (!activeOwner ||
        (activeOwner === "none"
          ? !site.owner
          : site.owner?.id === activeOwner)) &&
      [site.name, site.creator?.name, site.owner?.name].some((value) =>
        value?.toLocaleLowerCase().includes(query),
      ),
  );

  return {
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
  };
}
