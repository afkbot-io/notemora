import { useState } from "react";
import { CopyButton } from "./ui";
import { isMcpClient, mcpClients, mcpConfig } from "./mcp-config";
import type { McpClient } from "./mcp-config";

const guidePath = "/agents.md";
const skillPath = "/skills/notemora/SKILL.md";

export function McpSetup() {
  const [client, setClient] = useState<McpClient>("claude");
  const url = new URL("/mcp", location.origin).href;
  const guideUrl = new URL(guidePath, location.origin).href;
  const selected = mcpClients[client];
  const config =
    client === "claude" || client === "other" ? "" : mcpConfig(client, url);

  return (
    <section className="setup-panel mcp-setup" aria-labelledby="mcp-title">
      <div>
        <h2 id="mcp-title">Подключение MCP</h2>
        <p className="muted">
          Подключите Notemora по адресу сервера. Для доступа нужен персональный
          токен с правами на выбранные проекты.
        </p>
      </div>
      <div className="setup-actions">
        <code className="mcp-address">{url}</code>
        <CopyButton value={url}>Копировать URL MCP</CopyButton>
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
        <ol>
          <li>Выпустите персональный токен для нужных проектов.</li>
          {client === "claude" ? (
            <li>
              В Claude откройте Customize → Connectors → Add custom connector.
              Вставьте URL MCP. Выберите <strong>API key</strong> и способ
              передачи <strong>Authorization: Bearer</strong>. В поле ключа
              вставьте токен. Для общего коннектора ограничьте токен проектами,
              к которым нужен доступ всей команде.
            </li>
          ) : client === "other" ? (
            <li>
              Добавьте сервер типа Streamable HTTP. Вставьте URL MCP и настройте
              авторизацию Bearer с вашим токеном.
            </li>
          ) : (
            <li>
              Задайте <code>REVIEW_TOKEN</code> в окружении клиента. Добавьте
              запись в {"file" in selected && <code>{selected.file}</code>},
              сохранив остальные настройки.
            </li>
          )}
          <li>
            В новом чате вызовите <code>list_projects</code>, чтобы проверить
            доступ.
          </li>
        </ol>
        {config && (
          <pre
            tabIndex={0}
            aria-label={`Конфиг MCP для ${selected.name}`}
            translate="no"
          >
            <code>{config}</code>
          </pre>
        )}
        <div className="setup-actions">
          {config && (
            <CopyButton key={client} value={config}>
              Копировать конфиг
            </CopyButton>
          )}
          {"docs" in selected && (
            <a className="action-link" href={selected.docs}>
              Документация клиента
            </a>
          )}
        </div>
        {"skill" in selected && (
          <p className="mcp-skill muted">
            Сохраните скилл как <code>{selected.skill}</code> в рабочем проекте.
          </p>
        )}
      </details>
      <div className="setup-actions">
        <a
          className="action-link"
          href={guidePath}
          target="_blank"
          rel="noopener noreferrer"
        >
          Инструкция для агента
        </a>
        <CopyButton value={guideUrl}>
          Копировать ссылку на инструкцию
        </CopyButton>
        <a className="action-link" href={skillPath} download="SKILL.md">
          Скачать SKILL.md
        </a>
      </div>
    </section>
  );
}
