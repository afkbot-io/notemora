import { Icon } from "./Icon";

type PairProps = {
  versions: { version: number; publishedAt: string }[];
  left: number;
  right: number;
  disabled: boolean;
  onLeft: (version: number) => void;
  onRight: (version: number) => void;
};

/** Обе стороны сохраняют порядок версий, включая пропуски в истории. */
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
      isLeft ? row.version < right : row.version > left,
    );
    return (
      <select
        aria-label={isLeft ? "Сравнить с версией" : "Версия справа"}
        title={isLeft ? "Версия слева" : "Версия справа"}
        value={isLeft ? left : right}
        disabled={disabled || choices.length < 2}
        onChange={(event) =>
          (isLeft ? onLeft : onRight)(Number(event.target.value))
        }
      >
        {choices.map(({ version, publishedAt }) => (
          <option
            key={version}
            value={version}
            title={new Date(publishedAt).toLocaleDateString("ru-RU")}
          >
            v{version}
          </option>
        ))}
      </select>
    );
  }
  return (
    <div className="version-pair" role="group" aria-label="Сравниваемые версии">
      {picker(true)}
      <Icon name="right" />
      {picker(false)}
    </div>
  );
}
