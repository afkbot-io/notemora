export const mcpClients = {
  claude: {
    name: "Claude (веб и Desktop)",
    docs: "https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp",
  },
  "claude-code": {
    name: "Claude Code",
    docs: "https://code.claude.com/docs/en/mcp",
    file: ".mcp.json",
    skill: ".claude/skills/notemora/SKILL.md",
  },
  codex: {
    name: "Codex",
    docs: "https://learn.chatgpt.com/docs/extend/mcp?surface=cli",
    file: "~/.codex/config.toml",
    skill: ".agents/skills/notemora/SKILL.md",
  },
  cursor: {
    name: "Cursor",
    docs: "https://cursor.com/guides/coding-agent-mcp",
    file: "~/.cursor/mcp.json",
  },
  vscode: {
    name: "VS Code / GitHub Copilot",
    docs: "https://code.visualstudio.com/docs/agents/reference/mcp-configuration",
    file: "~/.copilot/mcp-config.json",
  },
  other: { name: "Другой MCP-клиент" },
};

export type McpClient = keyof typeof mcpClients;

export function isMcpClient(value: string): value is McpClient {
  return Object.hasOwn(mcpClients, value);
}

export function mcpConfig(
  client: Exclude<McpClient, "claude" | "other">,
  url: string,
) {
  if (client === "codex") {
    return `[mcp_servers.notemora]
url = ${JSON.stringify(url)}
bearer_token_env_var = "REVIEW_TOKEN"`;
  }
  return JSON.stringify(
    {
      mcpServers: {
        notemora: {
          ...(client === "cursor" ? {} : { type: "http" }),
          url,
          headers: {
            Authorization:
              client === "cursor"
                ? "Bearer ${env:REVIEW_TOKEN}"
                : "Bearer ${REVIEW_TOKEN}",
          },
          ...(client === "vscode" ? { tools: ["*"] } : {}),
        },
      },
    },
    null,
    2,
  );
}
