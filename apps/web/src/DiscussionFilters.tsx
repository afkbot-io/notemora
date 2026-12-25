import type { ProjectMember, Site } from "./api";
import type { useDiscussionFilters } from "./useDiscussionFilters";

export function DiscussionFilters({
  filters,
  siteRows,
  canAssign,
  candidates,
  busy,
  loading,
  load,
  clearLinkedThread,
}: {
  filters: ReturnType<typeof useDiscussionFilters>;
  siteRows: Site[];
  canAssign: boolean;
  candidates: ProjectMember[];
  busy: boolean;
  loading: boolean;
  load: () => Promise<void>;
  clearLinkedThread: () => void;
}) {
  const {
    surface,
    setSurface,
    expanded,
    setExpanded,
    assignee,
    setAssignee,
    status,
    setStatus,
    siteId,
    setSiteId,
    setReviewId,
    setArchived,
    search,
    setSearch,
  } = filters;
  const count = [surface, assignee, status].filter(Boolean).length;
  return (
    <div
      className={"filters discussion-filters" + (expanded ? " expanded" : "")}
    >
      <button
        className="mobile-filter"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        Фильтры
        {count > 0 && " · " + count}
      </button>
      <label className="sr-only" htmlFor="surface-filter">
        Источник
      </label>
      <select
        id="surface-filter"
        disabled={busy}
        value={surface}
        onChange={(event) => {
          clearLinkedThread();
          setSurface(event.target.value);
          setReviewId("");
          setArchived(false);
        }}
      >
        <option value="">Все источники</option>
        <option value="app">Приложение</option>
        <option value="storybook">Storybook</option>
        <option value="site">Опубликованные сайты</option>
      </select>
      {surface === "site" && (
        <select
          aria-label="Сайт"
          value={siteId}
          disabled={busy}
          onChange={(event) => {
            clearLinkedThread();
            setSiteId(event.target.value);
            setReviewId("");
          }}
        >
          <option value="">Все сайты</option>
          {siteRows.map((site) => (
            <option key={site.id} value={site.id}>
              {site.name}
              {site.url ? "" : " (ссылка закрыта)"}
            </option>
          ))}
        </select>
      )}
      {canAssign && (
        <select
          aria-label="Фильтр по ответственному"
          value={assignee}
          disabled={busy}
          onChange={(event) => {
            clearLinkedThread();
            setAssignee(event.target.value);
          }}
        >
          <option value="">Все ответственные</option>
          <option value="me">Назначено мне</option>
          <option value="unassigned">Без ответственного</option>
          {candidates.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </select>
      )}
      <select
        aria-label="Статус комментария"
        value={status}
        disabled={busy}
        onChange={(event) => {
          clearLinkedThread();
          setStatus(event.target.value);
        }}
      >
        <option value="">Все статусы</option>
        <option value="open">Открытые</option>
        <option value="fixed">Исправленные</option>
        <option value="confirmed">Подтверждённые</option>
      </select>
      <input
        aria-label="Поиск обсуждений"
        disabled={busy}
        type="search"
        maxLength={200}
        placeholder="Текст, автор или страница"
        value={search}
        onChange={(event) => {
          clearLinkedThread();
          setSearch(event.target.value);
        }}
      />
      <button
        aria-busy={loading}
        disabled={loading || busy}
        onClick={() => void load()}
      >
        {loading ? "Загрузка…" : "Обновить"}
      </button>
    </div>
  );
}
