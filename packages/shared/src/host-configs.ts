/**
 * MCP host integration registry — DATA, not code.
 *
 * Adding a new host (Windsurf, Claude Code, etc.) = appending one entry to HOSTS.
 * No per-host files. Pure functions; consumers compose them as needed.
 *
 * SOLID: single source of truth for "how do I connect this MCP to <client>?".
 */

import type { MCPManifest } from './types.js';

export interface HostSpec {
  key: string;
  label: string;
  /** Where the user puts the snippet on each OS (informational; first match wins). */
  filePath: string;
  /** Public docs page for the host's MCP integration. */
  docsUrl: string;
  /** Build the actual config string the user pastes. */
  build(name: string, endpoint: string): string;
}

const wrapJsonMcpServers = (name: string, endpoint: string) =>
  JSON.stringify({ mcpServers: { [name]: { url: endpoint } } }, null, 2);

const wrapZedContextServers = (name: string, endpoint: string) =>
  JSON.stringify({ context_servers: { [name]: { url: endpoint } } }, null, 2);

const wrapContinue = (name: string, endpoint: string) =>
  JSON.stringify({ experimental: { mcpServers: { [name]: { url: endpoint } } } }, null, 2);

const wrapVsCode = (name: string, endpoint: string) =>
  JSON.stringify({ 'mcp.servers': { [name]: { url: endpoint } } }, null, 2);

const wrapOpenAi = (name: string, endpoint: string) =>
  `import { Agent } from '@openai/agents';\nimport { MCPServerStreamableHttp } from '@openai/agents/mcp';\n\nconst mcp = new MCPServerStreamableHttp({ url: '${endpoint}', name: '${name}' });\nconst agent = new Agent({ name: '${name}-agent', mcpServers: [mcp] });`;

export const HOSTS: readonly HostSpec[] = [
  {
    key: 'claude_desktop',
    label: 'Claude Desktop',
    filePath:
      '~/Library/Application Support/Claude/claude_desktop_config.json (macOS) · %APPDATA%\\Claude\\claude_desktop_config.json (Windows) · ~/.config/Claude/claude_desktop_config.json (Linux)',
    docsUrl: 'https://modelcontextprotocol.io/quickstart/user',
    build: wrapJsonMcpServers,
  },
  {
    key: 'cursor',
    label: 'Cursor',
    filePath: '~/.cursor/mcp.json (global) or .cursor/mcp.json (project)',
    docsUrl: 'https://docs.cursor.com/context/model-context-protocol',
    build: wrapJsonMcpServers,
  },
  {
    key: 'zed',
    label: 'Zed',
    filePath: '~/.config/zed/settings.json',
    docsUrl: 'https://zed.dev/docs/assistant/context-servers',
    build: wrapZedContextServers,
  },
  {
    key: 'continue',
    label: 'Continue.dev',
    filePath: '~/.continue/config.json',
    docsUrl: 'https://docs.continue.dev/customize/deep-dives/mcp',
    build: wrapContinue,
  },
  {
    key: 'vscode',
    label: 'VS Code (with MCP extension)',
    filePath: '.vscode/settings.json',
    docsUrl: 'https://code.visualstudio.com/docs/copilot/mcp',
    build: wrapVsCode,
  },
  {
    key: 'openai_agent_sdk',
    label: 'OpenAI Agent SDK',
    filePath: 'your TypeScript/JavaScript app',
    docsUrl: 'https://openai.github.io/openai-agents-js/guides/mcp/',
    build: wrapOpenAi,
  },
];

export interface HostConfigBlock {
  key: string;
  label: string;
  filePath: string;
  docsUrl: string;
  /** The snippet the user pastes (JSON or code). */
  snippet: string;
  /** Hint about which language to syntax-highlight. */
  language: 'json' | 'typescript' | 'bash';
}

export interface MCPHandoff {
  /** Identity of the generated MCP. */
  name: string;
  description: string;
  toolCount: number;
  endpoint: string;
  transport: 'http';
  protocol: 'MCP 2025-03-26 / JSON-RPC 2.0';
  /** Per-host config snippets, one per HOSTS entry + a curl quick-test. */
  configs: HostConfigBlock[];
  /** Markdown tutorial that walks a non-developer through it. */
  tutorial: string;
}

export interface BuildHandoffOpts {
  manifest: MCPManifest;
  slug: string;
  endpoint: string;
}

function curlBlock(name: string, endpoint: string): HostConfigBlock {
  return {
    key: 'curl',
    label: 'curl (test the MCP without any client)',
    filePath: 'your terminal',
    docsUrl: 'https://spec.modelcontextprotocol.io/specification/server/tools/',
    snippet: `# List the tools this MCP exposes\ncurl -sS -X POST ${endpoint} \\\n  -H 'content-type: application/json' \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'\n\n# Call one\ncurl -sS -X POST ${endpoint} \\\n  -H 'content-type: application/json' \\\n  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"${name}","arguments":{}}}'`,
    language: 'bash',
  };
}

export function buildHandoff(opts: BuildHandoffOpts): MCPHandoff {
  const { manifest, slug, endpoint } = opts;
  const configs: HostConfigBlock[] = HOSTS.map((h) => ({
    key: h.key,
    label: h.label,
    filePath: h.filePath,
    docsUrl: h.docsUrl,
    snippet: h.build(slug, endpoint),
    language: h.key === 'openai_agent_sdk' ? 'typescript' : 'json',
  }));
  const sampleTool = manifest.tools[0]?.name ?? 'wallet.connect';
  configs.push(curlBlock(sampleTool, endpoint));

  return {
    name: manifest.name,
    description: manifest.description,
    toolCount: manifest.tools.length,
    endpoint,
    transport: 'http',
    protocol: 'MCP 2025-03-26 / JSON-RPC 2.0',
    configs,
    tutorial: buildTutorial({ manifest, slug, endpoint, sampleTool }),
  };
}

interface TutorialOpts {
  manifest: MCPManifest;
  slug: string;
  endpoint: string;
  sampleTool: string;
}

export function buildTutorial(opts: TutorialOpts): string {
  const { manifest, slug, endpoint, sampleTool } = opts;
  const lines: string[] = [
    `# How to use \`${manifest.name}\` (${manifest.tools.length} tools)`,
    ``,
    `Your MCP server is live at:`,
    ``,
    '```',
    endpoint,
    '```',
    ``,
    `Pick your AI client below, copy the snippet, and the agent will see ${manifest.tools.length} new tools (e.g. \`${sampleTool}\`).`,
    ``,
    `## Quick test (no client required)`,
    ``,
    '```bash',
    `curl -sS -X POST ${endpoint} \\`,
    `  -H 'content-type: application/json' \\`,
    `  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
    '```',
    ``,
    `Expected: a JSON-RPC 2.0 response with a \`tools\` array of ${manifest.tools.length} items.`,
    ``,
  ];

  for (const h of HOSTS) {
    lines.push(`## ${h.label}`, ``, `Edit \`${h.filePath}\` and merge:`, ``);
    lines.push(h.key === 'openai_agent_sdk' ? '```ts' : '```json');
    lines.push(h.build(slug, endpoint));
    lines.push('```', ``, `Docs: ${h.docsUrl}`, ``);
  }

  lines.push(
    `## What works server-side vs browser-only`,
    ``,
    `Tools marked \`serverCompatible: true\` (e.g. \`payment.x402\`, \`reputation.read\`) execute fully via this MCP server. Browser-only tools (wallet pop-ups, signing) return a structured \`{ "error": "browser-only" }\` and require the in-browser \`@phamnim/web3-webmcp\` SDK to actually run.`,
    ``,
    `## Slug`,
    ``,
    `\`${slug}\` — keep this private if you charge per call (x402 paid mode).`,
    ``,
  );
  return lines.join('\n');
}
