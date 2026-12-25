import { message, type Site } from "./api";
import type { CatalogTask } from "./SiteCatalogDialog";
import { startSiteDrag, type SiteDrag } from "./SiteFolderTree";
import { SitePreview } from "./SitePreview";
import { ActionMenu } from "./ActionMenu";

/** Действия над одной сборкой не изменяют фильтры и выбор папки. */
export function SiteCard({
  site,
  active,
  onPreview,
  location,
  manageable,
  busy,
  discuss,
  open,
  setDragged,
  setFeedback,
  setError,
}: {
  site: Site;
  active: boolean;
  onPreview: () => void;
  location: string | false;
  manageable: boolean;
  busy: boolean;
  discuss: (site: Site) => void;
  open: (task: CatalogTask) => void;
  setDragged: (value?: SiteDrag) => void;
  setFeedback: (value: string) => void;
  setError: (value: string) => void;
}) {
  return (
    <li className="site-row">
      <SitePreview
        key={site.id + ":" + site.version}
        site={site}
        active={active}
        onPreview={onPreview}
      />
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
          <span className="sr-only">Версия {site.version} · </span>
          {site.publicUrl ? "Публичный" : "Приватный"}
          {location ? " · " + location : ""}
        </span>
      </div>
      <div className="site-owner">
        <span className="muted small">Автор</span>
        {site.creator?.name ?? "Нет данных"}
      </div>
      <div className="site-owner">
        <span className="muted small">Владелец</span>
        {site.owner?.name ?? "Не назначен"}
      </div>
      <div className="site-deadline">
        <span className="muted small">
          {site.expiresAt ? "Доступ до" : "Срок"}
        </span>
        {site.expiresAt ? (
          <time dateTime={site.expiresAt}>
            {new Date(site.expiresAt).toLocaleDateString("ru-RU", {
              day: "numeric",
              month: "short",
              year: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            })}
          </time>
        ) : (
          "Бессрочно"
        )}
      </div>
      {site.publicUrl && (
        <button
          className="share-link"
          onClick={() =>
            void navigator.clipboard
              .writeText(site.publicUrl ?? "")
              .then(() => setFeedback("Публичная ссылка скопирована."))
              .catch(() => setError("Проверьте доступ к буферу обмена."))
          }
        >
          Копировать публичную ссылку
        </button>
      )}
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
                onClick={() => open({ kind: "share", site })}
              >
                {site.publicUrl
                  ? "Отключить публичную ссылку"
                  : "Открыть публичный доступ"}
              </button>
              <button
                disabled={busy}
                onClick={() => open({ kind: "duration", site })}
              >
                Изменить срок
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
}
