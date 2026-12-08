const localArgs = [
  "--directory",
  "/absolute/path/to/notemora",
  "run",
  "--frozen",
  "review-mcp",
];

export const mcpClients = {
  codex: {
    name: "Codex",
    docs: "https://learn.chatgpt.com/docs/extend/mcp?surface=cli",
  },
  "claude-code": {
    name: "Claude Code",
    docs: "https://code.claude.com/docs/en/mcp",
  },
  "claude-desktop": {
    name: "Claude Desktop (macOS)",
    docs: "https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop",
  },
  cursor: {
    name: "Cursor",
    docs: "https://cursor.com/guides/coding-agent-mcp",
  },
  vscode: {
    name: "VS Code / GitHub Copilot",
    docs: "https://code.visualstudio.com/docs/agents/reference/mcp-configuration",
  },
  other: { name: "Другой MCP-клиент", docs: "" },
  cloud: { name: "Веб, облако и CI", docs: "" },
};

export type McpClient = keyof typeof mcpClients;

export function isMcpClient(value: string): value is McpClient {
  return Object.hasOwn(mcpClients, value);
}

export function desktopKeychainItem(origin: string) {
  return `Notemora MCP (${new URL(origin).host})`;
}

export function mcpConfig(client: McpClient, origin: string) {
  const env = { REVIEW_SERVICE_URL: origin };
  const server = { command: "uv", args: localArgs };
  switch (client) {
    case "codex":
      return `[mcp_servers.notemora]
command = "uv"
args = [
  "--directory",
  "/absolute/path/to/notemora",
  "run", "--frozen", "review-mcp"
]
env_vars = ["REVIEW_TOKEN"]

[mcp_servers.notemora.env]
REVIEW_SERVICE_URL = ${JSON.stringify(origin)}`;
    case "claude-desktop":
      return JSON.stringify(
        {
          mcpServers: {
            notemora: {
              command: "/bin/sh",
              args: [
                "-c",
                'REVIEW_TOKEN=$(/usr/bin/security find-generic-password -s "$1" -a notemora-mcp -w) || exit 1; shift; export REVIEW_TOKEN; exec "$@"',
                "notemora-mcp",
                desktopKeychainItem(origin),
                "/absolute/path/to/uv",
                ...localArgs,
              ],
              env,
            },
          },
        },
        null,
        2,
      );
    case "claude-code":
    case "cursor":
    case "vscode":
      return JSON.stringify(
        {
          mcpServers: {
            notemora: {
              ...(client === "cursor" ? {} : { type: "stdio" }),
              ...server,
              env: {
                ...env,
                REVIEW_TOKEN:
                  client === "cursor"
                    ? "${env:REVIEW_TOKEN}"
                    : "${REVIEW_TOKEN}",
              },
            },
          },
        },
        null,
        2,
      );
    case "other":
      return JSON.stringify(
        {
          transport: "stdio",
          command: server.command,
          args: server.args,
          env,
        },
        null,
        2,
      );
    case "cloud": {
      const projectsUrl = (origin + "/api/projects").replaceAll("'", "'\\''");
      return [
        "(",
        '  : "${REVIEW_TOKEN:?Задайте REVIEW_TOKEN в окружении}"',
        '  printf "Authorization: Bearer %s\\n" "$REVIEW_TOKEN" |',
        "    curl --fail-with-body --silent --show-error --max-time 20 \\",
        `      --header @- '${projectsUrl}'`,
        ")",
      ].join("\n");
    }
  }
}
