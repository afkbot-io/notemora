import { Icon } from "./Icon";

export const initialLayers = {
  split: false,
  highlight: true,
  overlay: false,
  opacity: 50,
};
export type Layers = typeof initialLayers;

type PairProps = {
  versions: { version: number; publishedAt: string; releaseTag?: string }[];
  left?: number;
  right: number;
  disabled: boolean;
  onLeft: (version: number) => void;
  onRight: (version: number) => void;
};

/** Пустая левая сторона оставляет открытой только выбранную страницу. */
export function VersionPair({
  versions,
  left,
  right,
  disabled,
  onLeft,
  onRight,
}: PairProps) {
  function picker(isLeft: boolean) {
    const choices = versions.filter((row) =>
      isLeft ? row.version < right : !left || row.version > left,
    );
    const label = isLeft
      ? "Сравнить с версией"
      : left
        ? "Версия справа"
        : "Версия сайта";
    return (
      <select
        aria-label={label}
        title={label}
        value={isLeft ? (left ?? "") : right}
        disabled={disabled || choices.length < (isLeft ? 1 : 2)}
        onChange={(event) => {
          if (isLeft && !event.target.value)
            event.currentTarget.focus({ preventScroll: true });
          (isLeft ? onLeft : onRight)(Number(event.target.value));
        }}
      >
        {isLeft && (
          <option value="" aria-label="Без сравнения">
            —
          </option>
        )}
        {choices.map(({ version, publishedAt, releaseTag }) => (
          <option
            key={version}
            value={version}
            title={new Date(publishedAt).toLocaleDateString("ru-RU")}
          >
            v{version}
            {releaseTag ? " · " + releaseTag : ""}
          </option>
        ))}
      </select>
    );
  }
  return (
    <div className="version-pair" role="group" aria-label="Сравниваемые версии">
      {versions.length > 1 && (
        <>
          {picker(true)}
          <Icon name="right" />
        </>
      )}
      {picker(false)}
    </div>
  );
}

export function LayerControls({
  layers,
  change,
  left,
  right,
  disabled,
}: {
  layers: Layers;
  change: (next: Layers) => void;
  left: number;
  right: number;
  disabled: boolean;
}) {
  function button(
    name: "single" | "split" | "highlight" | "overlay",
    label: string,
    pressed: boolean,
    next: Partial<Layers>,
  ) {
    return (
      <button
        aria-label={label}
        title={label}
        aria-pressed={pressed}
        disabled={disabled}
        onClick={() => change({ ...layers, ...next })}
      >
        <Icon name={name} />
      </button>
    );
  }
  return (
    <>
      <div className="layer-group" role="group" aria-label="Вид сравнения">
        {button("single", "Одна версия", !layers.split, { split: false })}
        {button("split", "Рядом", layers.split, { split: true })}
      </div>
      <div className="layer-group" role="group" aria-label="Слои новой версии">
        {button("highlight", "Подсветка изменений", layers.highlight, {
          highlight: !layers.highlight,
        })}
        {button("overlay", "Наложение", layers.overlay, {
          overlay: !layers.overlay,
        })}
      </div>
      {layers.overlay && (
        <div className="layer-slider">
          v{left}
          <input
            type="range"
            min="0"
            max="100"
            aria-label="Доля новой версии"
            aria-valuetext={layers.opacity + "%"}
            value={layers.opacity}
            onChange={(e) =>
              change({ ...layers, opacity: Number(e.target.value) })
            }
          />
          v{right}
          <output>{layers.opacity}%</output>
        </div>
      )}
    </>
  );
}
