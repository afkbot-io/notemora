import { CopyButton } from "./ui";

const guidePath = "/agents.md";
const skillPath = "/skills/notemora/SKILL.md";

export function McpSetup() {
  const guideUrl = new URL(guidePath, location.origin).href;
  const config = `[mcp_servers.notemora]
command = "uv"
args = ["--directory", "/absolute/path/to/notemora", "run", "--frozen", "review-mcp"]
env_vars = ["REVIEW_TOKEN"]

[mcp_servers.notemora.env]
REVIEW_SERVICE_URL = ${JSON.stringify(location.origin)}`;

  return (
    <section className="setup-panel mcp-setup" aria-labelledby="mcp-title">
      <div>
        <h2 id="mcp-title">Подключение MCP</h2>
        <p className="muted">
          Передайте агенту ссылку на инструкцию. Она описывает подключение,
          работу с обсуждениями и публикацию сайтов.
        </p>
      </div>
      <div className="setup-actions">
        <a
          className="action-link"
          href={guidePath}
          target="_blank"
          rel="noopener noreferrer"
        >
          Инструкция для агента
        </a>
        <CopyButton value={guideUrl}>Копировать ссылку</CopyButton>
        <a className="action-link" href={skillPath} download="SKILL.md">
          Скачать SKILL.md
        </a>
      </div>
      <details className="mcp-config">
        <summary>Настроить Codex</summary>
        <ol>
          <li>
            Клонируйте{" "}
            <a href="https://github.com/afkbot-io/notemora">
              репозиторий Notemora
            </a>
            . Запустите <code>uv sync --frozen</code> в его папке.
          </li>
          <li>
            Выпустите токен для нужных проектов. Передайте его в окружение Codex
            через <code>REVIEW_TOKEN</code>.
          </li>
          <li>
            Добавьте конфиг в <code>~/.codex/config.toml</code>, укажите путь к
            клону и перезапустите Codex. Попросите вызвать{" "}
            <code>list_projects</code>.
          </li>
        </ol>
        <pre tabIndex={0} aria-label="Конфиг MCP для Codex" translate="no">
          <code>{config}</code>
        </pre>
        <CopyButton value={config}>Копировать конфиг</CopyButton>
      </details>
    </section>
  );
}
