import { date } from "./api";
import type { Site, Thread } from "./api";

const plurals = new Intl.PluralRules("ru");
const messageWord: Record<string, string> = {
  one: "сообщение",
  few: "сообщения",
  many: "сообщений",
};

export function sourceName(thread: Thread, sites: ReadonlyMap<string, Site>) {
  const { surface, siteId, siteName } = thread.context;
  if (surface === "site")
    return (siteId && sites.get(siteId)?.name) || siteName || "Сайт";
  return surface === "storybook" ? "Storybook" : "Приложение";
}

export function ThreadGroups({
  threads,
  sites,
  selected,
  busy,
  select,
}: {
  threads: Thread[];
  sites: ReadonlyMap<string, Site>;
  selected: string;
  busy: boolean;
  select: (id: string) => void;
}) {
  const groups = new Map<string, { name: string; threads: Thread[] }>();
  for (const thread of threads) {
    const key = thread.context.siteId ?? thread.context.surface;
    const group = groups.get(key);
    if (group) group.threads.push(thread);
    else
      groups.set(key, { name: sourceName(thread, sites), threads: [thread] });
  }
  return Array.from(groups, ([id, group]) => (
    <section
      className="thread-group"
      aria-labelledby={`thread-group-${id}`}
      key={id}
    >
      <h2 id={`thread-group-${id}`}>{group.name}</h2>
      <ul className="thread-items">
        {group.threads.map((thread) => {
          const last = thread.comments.at(-1);
          return (
            <li key={thread.id}>
              <button
                type="button"
                className={
                  thread.id === selected ? "thread-row selected" : "thread-row"
                }
                aria-pressed={thread.id === selected}
                disabled={busy}
                onClick={() => select(thread.id)}
              >
                <span className="thread-row-top">
                  <span>{thread.context.pageTitle}</span>
                  {last && (
                    <time dateTime={last.createdAt}>
                      {date(last.createdAt)}
                    </time>
                  )}
                </span>
                <strong>{thread.anchor.label}</strong>
                <span className="thread-excerpt">
                  {thread.comments[0]?.body}
                </span>
                <span className="thread-row-foot">
                  <span>{thread.assignee?.name ?? "Без ответственного"}</span>
                  <span>
                    {thread.comments.length}{" "}
                    {messageWord[plurals.select(thread.comments.length)]}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  ));
}
