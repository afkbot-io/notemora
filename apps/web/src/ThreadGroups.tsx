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
  status,
  sites,
  selected,
  busy,
  select,
}: {
  threads: Thread[];
  status: string;
  sites: ReadonlyMap<string, Site>;
  selected: string;
  busy: boolean;
  select: (id: string) => void;
}) {
  const groups: { key: string; id: string; name: string; threads: Thread[] }[] =
    [];
  for (const thread of threads) {
    const key = thread.context.siteId ?? thread.context.surface;
    const previous = groups.at(-1);
    if (previous?.key === key) previous.threads.push(thread);
    else
      groups.push({
        key,
        id: thread.id,
        name: sourceName(thread, sites),
        threads: [thread],
      });
  }
  return groups.map((group) => (
    <section
      className="thread-group"
      aria-labelledby={`thread-group-${group.id}`}
      key={group.id}
    >
      <h2 id={`thread-group-${group.id}`}>{group.name}</h2>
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
                  <span>
                    {thread.context.pageTitle}
                    {thread.siteVersion && " · v" + thread.siteVersion}
                  </span>
                  {last && (
                    <time dateTime={last.createdAt}>
                      {date(last.createdAt)}
                    </time>
                  )}
                </span>
                <strong>{thread.anchor.label}</strong>
                <span className="thread-excerpt">
                  {
                    (status
                      ? thread.comments.find(
                          (comment) => comment.status === status,
                        )
                      : thread.comments[0]
                    )?.body
                  }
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
