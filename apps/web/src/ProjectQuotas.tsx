import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod/mini";
import { ApiError, message, request } from "./api";
import type { Project } from "./api";
import { Modal, Notice } from "./ui";
import { maxArchiveMiB } from "./site-limits";

const quotaSchema = z.object({
  maxSites: z.int(),
  maxArchiveMiB: z.int(),
  maxFileMiB: z.int(),
  maxExpandedMiB: z.int(),
  maxEntries: z.int(),
  maxStorageMiB: z.int(),
  maxVersions: z.int(),
  versionDays: z.int(),
  activeSites: z.int(),
  usedBytes: z.int(),
});
type Quotas = z.infer<typeof quotaSchema>;
type Limit = Exclude<keyof Quotas, "usedBytes" | "activeSites">;
const fields = {
  maxSites: ["Активных сайтов", 1, 500],
  maxStorageMiB: ["Хранилище, МиБ", 0, 102400],
  maxArchiveMiB: ["ZIP, МиБ", 1, 64],
  maxExpandedMiB: ["После распаковки, МиБ", 1, 128],
  maxFileMiB: ["Один файл, МиБ", 1, 64],
  maxEntries: ["Файлов и папок", 1, 4096],
  maxVersions: ["Версий на сайт", 0, 1000],
  versionDays: ["Срок истории, дней", 1, 3650],
} as const satisfies Record<Limit, readonly [string, number, number]>;

function QuotaForm({
  projectId,
  saved,
}: {
  projectId: string;
  saved: () => void;
}) {
  const path = "/v1/projects/" + projectId + "/site-quotas";
  const [values, setValues] = useState<Quotas>();
  const [forever, setForever] = useState(false);
  const [error, setError] = useState("");
  const [prune, setPrune] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void request(path, quotaSchema, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) {
          setValues(result);
          setForever(result.versionDays === 0);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(message(e));
      });
    return () => controller.abort();
  }, [path]);
  if (!values)
    return error ? (
      <Notice>{error}</Notice>
    ) : (
      <p role="status" className="busy">
        Загружаем квоты…
      </p>
    );
  const current = values;
  function field(key: Limit) {
    const [label, min, max] = fields[key];
    return (
      <label key={key}>
        {label}
        <input
          type="number"
          inputMode="numeric"
          name={key}
          min={min}
          max={max}
          required
          defaultValue={
            key === "versionDays" ? current.versionDays || 30 : current[key]
          }
        />
      </label>
    );
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const changes: Partial<Record<Limit, number>> = {};
    for (const key of Object.keys(fields) as Limit[]) {
      const value =
        key === "versionDays" && forever ? 0 : Number(data.get(key));
      if (value !== current[key]) changes[key] = value;
    }
    const query = prune ? "?allowPrune=true&pruneLimit=" + prune : "";
    setBusy(true);
    setError("");
    try {
      await request(path + query, quotaSchema, {
        method: "PUT",
        body: changes,
      });
      saved();
    } catch (failure) {
      setError(message(failure));
      setPrune(failure instanceof ApiError ? failure.pruneCount : 0);
    } finally {
      setBusy(false);
    }
  }
  const usage = (values.usedBytes / 1048576).toLocaleString("ru-RU", {
    maximumFractionDigits: 2,
  });
  return (
    <form
      onSubmit={submit}
      onChange={() => {
        setPrune(0);
        setError("");
      }}
    >
      <p className="muted small">
        Занято {usage} МиБ · Активных сайтов {values.activeSites}
      </p>
      <fieldset className="quota-grid" disabled={busy}>
        <legend>Проект</legend>
        {field("maxSites")}
        {field("maxStorageMiB")}
        <p className="muted small">0 МиБ — без общего лимита.</p>
      </fieldset>
      <fieldset className="quota-grid" disabled={busy}>
        <legend>Одна сборка</legend>
        {field("maxArchiveMiB")}
        {field("maxExpandedMiB")}
        {field("maxFileMiB")}
        {field("maxEntries")}
      </fieldset>
      <fieldset className="quota-grid" disabled={busy}>
        <legend>История версий</legend>
        {field("maxVersions")}
        {!forever && field("versionDays")}
        <label className="inline-actions">
          <input
            type="checkbox"
            checked={forever}
            onChange={(event) => setForever(event.target.checked)}
          />
          Хранить бессрочно
        </label>
        <p className="muted small">
          Текущая версия входит в число версий и доступна весь срок публикации.
          0 — без ограничения количества. Срок истории отсчитывается от выпуска
          каждой версии.
        </p>
      </fieldset>
      {error && <Notice>{error}</Notice>}
      <button
        className={prune ? "danger" : "primary"}
        type="submit"
        disabled={busy}
      >
        {busy ? "Сохраняем…" : prune ? "Удалить и сохранить" : "Сохранить"}
      </button>
    </form>
  );
}

/** Квоты меняет администратор проекта, расход места запрашиваем при открытии. */
export function ProjectQuotas({
  project,
  reload,
}: {
  project: Project;
  reload: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  const limits = project.siteQuotas;
  const days = limits?.versionDays ?? 30;
  return (
    <section className="workspace-card">
      <div className="workspace-card-heading">
        <h2>Квоты и версии</h2>
        <button
          onClick={() => {
            setFeedback("");
            setOpen(true);
          }}
        >
          Настроить квоты
        </button>
      </div>
      <p className="muted">
        ZIP до {limits?.maxArchiveMiB ?? maxArchiveMiB} МиБ ·{" "}
        {days ? "История за " + days + " дн." : "Бессрочная история"} ·{" "}
        {limits?.maxVersions
          ? "Версий на сайт — " + limits.maxVersions
          : "Без лимита версий"}
      </p>
      {feedback && <p role="status">{feedback}</p>}
      {open && (
        <Modal title="Квоты и версии" close={() => setOpen(false)}>
          <QuotaForm
            projectId={project.id}
            saved={() => {
              setOpen(false);
              setFeedback("Квоты сохранены.");
              void reload().catch((failure) => setFeedback(message(failure)));
            }}
          />
        </Modal>
      )}
    </section>
  );
}
