import { useState } from "react";
import { CopyButton } from "./ui";
import {
  desktopKeychainItem,
  isMcpClient,
  mcpAdapterPath,
  mcpClients,
  mcpConfig,
} from "./mcp-config";
import type { McpClient } from "./mcp-config";

const guidePath = "/agents.md";
const skillPath = "/skills/notemora/SKILL.md";

const configFiles = {
  codex: "~/.codex/config.toml",
  "claude-code": ".mcp.json",
  "claude-desktop": "claude_desktop_config.json",
  cursor: "~/.cursor/mcp.json",
  vscode: "~/.copilot/mcp-config.json",
};

const skillFiles = {
  codex: ".agents/skills/notemora/SKILL.md",
  "claude-code": ".claude/skills/notemora/SKILL.md",
};

function LocalSetup({
  client,
  origin,
}: {
  client: Exclude<McpClient, "cloud">;
  origin: string;
}) {
  return (
    <ol>
      <li>
        Установите{" "}
        <a href="https://docs.astral.sh/uv/getting-started/installation/">uv</a>
        . При первом запуске он скачает MCP-адаптер с этого сервера и установит
        его зависимости в отдельное окружение.
      </li>
      <li>
        Выпустите токен для нужных проектов.{" "}
        {client === "claude-desktop" ? (
          <>
            В Связке ключей macOS создайте запись{" "}
            <code>{desktopKeychainItem(origin)}</code> с учётной записью{" "}
            <code>notemora-mcp</code>. В поле пароля вставьте токен.
          </>
        ) : (
          <>
            Задайте <code>REVIEW_TOKEN</code> в окружении, из которого
            запускаете клиент.
          </>
        )}
      </li>
      <li>
        {client === "other" ? (
          <>
            Добавьте локальный сервер с транспортом stdio. Перенесите команду,
            аргументы и адрес из примера в поля клиента и передайте адаптеру{" "}
            <code>REVIEW_TOKEN</code> из окружения.
          </>
        ) : (
          <>
            Добавьте запись в <code>{configFiles[client]}</code>, сохранив
            остальные настройки.{" "}
            {client === "claude-desktop" && (
              <>
                Файл открывается через Settings → Developer → Edit Config.
                Подставьте полный путь к uv.{" "}
              </>
            )}
            {client === "claude-code" && (
              <>Файл лежит в корне вашего рабочего проекта. </>
            )}
            {client === "vscode" && (
              <>Этот вариант для Copilot CLI и режима Copilot в VS Code. </>
            )}
          </>
        )}{" "}
        Перезапустите клиент. Если он не видит uv, укажите полный путь к нему в
        конфиге.{" "}
        {client === "claude-code" && (
          <>
            При запросе подтвердите подключение в <code>/mcp</code>.{" "}
          </>
        )}
        {client === "claude-desktop" && (
          <>Разрешите чтение записи из Связки ключей при запуске. </>
        )}
        Вызовите <code>list_projects</code>.
      </li>
    </ol>
  );
}

function CloudSetup() {
  return (
    <div className="mcp-details">
      <p>
        Для <code>claude.ai</code> и веб-коннектора ChatGPT нужен удалённый MCP
        по HTTPS. Notemora предоставляет локальный MCP и HTTPS API.
      </p>
      <p>
        В облачной задаче с терминалом или в CI разрешите доступ к домену
        Notemora, передайте токен как защищённую переменную{" "}
        <code>REVIEW_TOKEN</code> и проверьте список проектов командой ниже.
      </p>
    </div>
  );
}

export function McpSetup() {
  const [client, setClient] = useState<McpClient>("codex");
  const origin = location.origin;
  const guideUrl = new URL(guidePath, origin).href;
  const config = mcpConfig(client, origin);
  const { name, docs } = mcpClients[client];
  const skill =
    client === "codex" || client === "claude-code" ? skillFiles[client] : "";

  return (
    <section className="setup-panel mcp-setup" aria-labelledby="mcp-title">
      <div>
        <h2 id="mcp-title">Подключение MCP</h2>
        <p className="muted">
          Выберите клиент или передайте агенту ссылку на инструкцию.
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
        <a
          className="action-link"
          href={mcpAdapterPath}
          download="review-mcp.py"
        >
          Скачать review-mcp.py
        </a>
        <a className="action-link" href={skillPath} download="SKILL.md">
          Скачать SKILL.md
        </a>
      </div>
      <div className="mcp-client">
        <label htmlFor="mcp-client">MCP-клиент</label>
        <select
          id="mcp-client"
          value={client}
          onChange={(event) => {
            if (isMcpClient(event.target.value)) setClient(event.target.value);
          }}
        >
          {Object.entries(mcpClients).map(([id, option]) => (
            <option key={id} value={id}>
              {option.name}
            </option>
          ))}
        </select>
      </div>
      <details className="mcp-config">
        <summary>Показать настройки</summary>
        {client === "cloud" ? (
          <CloudSetup />
        ) : (
          <LocalSetup client={client} origin={origin} />
        )}
        <pre
          tabIndex={0}
          aria-label={
            client === "cloud" ? "Проверка API" : `Конфиг MCP для ${name}`
          }
          translate="no"
        >
          <code>{config}</code>
        </pre>
        <div className="setup-actions">
          <CopyButton key={client} value={config}>
            {client === "cloud" ? "Копировать команду" : "Копировать конфиг"}
          </CopyButton>
          {docs && (
            <a className="action-link" href={docs}>
              Документация клиента
            </a>
          )}
          {client !== "cloud" && (
            <a
              className="action-link"
              href="https://github.com/afkbot-io/notemora"
            >
              Исходный код
            </a>
          )}
        </div>
        {skill && (
          <p className="mcp-skill muted">
            Сохраните скилл как <code>{skill}</code> в рабочем проекте.
          </p>
        )}
      </details>
    </section>
  );
}
