// SPDX-License-Identifier: Apache-2.0
// Verified December 2026 AI host catalog and MCP connection recipe builder across 13+ AI platforms.
// Pure data with zero static or dynamic node:* imports so Cloudflare Workers and browser bundles load it unchanged.

export type HostId =
  | 'claude'
  | 'openai'
  | 'xai'
  | 'antigravity'
  | 'copilot'
  | 'devin'
  | 'cursor'
  | 'windsurf'
  | 'zed'
  | 'opencode'
  | 'goose'
  | 'ollama'
  | 'lmstudio';

export interface HostInfo {
  id: HostId;
  name: string;
  category: 'desktop_and_cli' | 'desktop' | 'open_weight' | 'enterprise';
  configPath: string;
  configKey: string;
  supportsRemoteOAuth: boolean;
  supportsStdio: boolean;
  skillsDiscovery: string;
  notes: string;
}

export interface HostRecipe {
  id: HostId;
  name: string;
  configPath: string;
  remoteCli?: string;
  stdioCli?: string;
  remoteStep: string;
  stdioStep: string;
  remoteConfig?: string;
  stdioConfig: string;
  deeplink?: string;
}

/**
 * China-hosted AI platforms excluded per Linken security and privacy policy.
 * Linken excludes dedicated integrations for these providers to keep member data and workflows isolated.
 */
export const EXCLUDED_AI_PLATFORMS = [
  'DeepSeek',
  'Qwen',
  'Kimi / Moonshot',
  'Zhipu / GLM',
  'MiniMax',
  'Baidu',
  'Alibaba',
  'Tencent',
  'ByteDance',
] as const;

const DEFAULT_MCP_URL = 'https://linken.example.com/mcp';
const NPX_PKG = '@colorado-startups/linken';

export const AI_HOSTS: readonly HostInfo[] = [
  {
    id: 'claude',
    name: 'Claude Desktop (Chat, Cowork, Code)',
    category: 'desktop',
    configPath: 'claude_desktop_config.json',
    configKey: 'mcpServers.linken',
    supportsRemoteOAuth: true,
    supportsStdio: true,
    skillsDiscovery: 'Marketplace plugin skills or MCP skills/list across Chat, Cowork, and Code',
    notes: 'Connect remote OAuth via Customize -> Connectors -> Add custom connector, drag .mcpb, or install the plugin.',
  },
  {
    id: 'openai',
    name: 'OpenAI (ChatGPT Connectors & Codex CLI/Desktop)',
    category: 'desktop_and_cli',
    configPath: '~/.codex/config.toml',
    configKey: 'mcp_servers.linken',
    supportsRemoteOAuth: true,
    supportsStdio: true,
    skillsDiscovery: 'Auto-discovers .agents/skills/linken-*/SKILL.md + MCP skills/list',
    notes: 'Pair ChatGPT Connectors via Streamable HTTP OAuth or register Codex CLI/Desktop in ~/.codex/config.toml.',
  },
  {
    id: 'xai',
    name: 'xAI (Grok Build)',
    category: 'desktop_and_cli',
    configPath: '~/.grok/mcp.json',
    configKey: 'mcpServers.linken',
    supportsRemoteOAuth: true,
    supportsStdio: true,
    skillsDiscovery: 'MCP skills/list + .agents/skills/linken-*/SKILL.md',
    notes: 'Connect Grok Build via ~/.grok/mcp.json or remote Streamable HTTP MCP.',
  },
  {
    id: 'antigravity',
    name: 'Antigravity / Gemini',
    category: 'desktop_and_cli',
    configPath: '~/.gemini/config/mcp_config.json',
    configKey: 'mcpServers.linken',
    supportsRemoteOAuth: true,
    supportsStdio: true,
    skillsDiscovery: 'Auto-discovers .agents/skills/linken-*/SKILL.md',
    notes: 'Register remote HTTP or local stdio directly with the agy CLI.',
  },
  {
    id: 'copilot',
    name: 'Microsoft 365 Copilot / GitHub Copilot',
    category: 'enterprise',
    configPath: 'Teams Dev Portal / .vscode/mcp.json',
    configKey: 'mcpServers.linken',
    supportsRemoteOAuth: true,
    supportsStdio: true,
    skillsDiscovery: 'MCP skills/list + manifest instructions',
    notes: 'Pair M365 Copilot via Teams Dev Portal OAuth + .zip, or GitHub Copilot via .vscode/mcp.json.',
  },
  {
    id: 'devin',
    name: 'Devin Desktop / CLI',
    category: 'desktop_and_cli',
    configPath: '~/.config/devin/mcp_config.json',
    configKey: 'mcpServers.linken',
    supportsRemoteOAuth: true,
    supportsStdio: true,
    skillsDiscovery: 'MCP skills/list + .agents/skills/linken-*/SKILL.md',
    notes: 'Supports user-scoped CLI registration for both remote HTTP and local stdio.',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    category: 'desktop',
    configPath: '~/.cursor/mcp.json',
    configKey: 'mcpServers.linken',
    supportsRemoteOAuth: true,
    supportsStdio: true,
    skillsDiscovery: '.cursor-plugin/plugin.json skills + .agents/skills/linken-*/SKILL.md',
    notes: 'Install via ~/.cursor/mcp.json or load .cursor-plugin/plugin.json directly.',
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    category: 'desktop',
    configPath: '~/.codeium/windsurf/mcp_config.json',
    configKey: 'mcpServers.linken',
    supportsRemoteOAuth: true,
    supportsStdio: true,
    skillsDiscovery: 'MCP skills/list + .agents/skills/linken-*/SKILL.md',
    notes: 'Supports local stdio and remote Streamable HTTP via serverUrl in mcp_config.json.',
  },
  {
    id: 'zed',
    name: 'Zed Desktop',
    category: 'desktop',
    configPath: '~/.config/zed/settings.json',
    configKey: 'context_servers.linken',
    supportsRemoteOAuth: true,
    supportsStdio: true,
    skillsDiscovery: 'MCP skills/list + .agents/skills/linken-*/SKILL.md',
    notes: 'Remote OAuth entry omits headers; stdio entry sets command and args.',
  },
  {
    id: 'opencode',
    name: 'OpenCode Desktop / CLI',
    category: 'desktop_and_cli',
    configPath: '~/.config/opencode/opencode.json',
    configKey: 'mcp.linken',
    supportsRemoteOAuth: true,
    supportsStdio: true,
    skillsDiscovery: 'Auto-discovers .agents/skills/linken-*/SKILL.md alongside open-weight models',
    notes: 'Uses mcp.linken and environment in opencode.json.',
  },
  {
    id: 'goose',
    name: 'Goose Desktop / CLI',
    category: 'desktop_and_cli',
    configPath: '~/.config/goose/config.yaml',
    configKey: 'extensions.linken',
    supportsRemoteOAuth: true,
    supportsStdio: true,
    skillsDiscovery: '.agents/skills/linken-*/SKILL.md + MCP skills/list',
    notes: 'Supports one-click goose:// deeplink and YAML entries using uri: for streamable_http.',
  },
  {
    id: 'ollama',
    name: 'Ollama / Open WebUI',
    category: 'open_weight',
    configPath: '~/.ollama/mcp_config.json',
    configKey: 'mcpServers.linken',
    supportsRemoteOAuth: true,
    supportsStdio: true,
    skillsDiscovery: '.agents/skills/linken-*/SKILL.md + MCP skills/list',
    notes: 'Run open-weight local models via ollmcp, Open WebUI External Tools (mcpo / HTTP), OpenCode, or Goose.',
  },
  {
    id: 'lmstudio',
    name: 'LM Studio / AnythingLLM',
    category: 'open_weight',
    configPath: '~/.lmstudio/mcp.json',
    configKey: 'mcpServers.linken',
    supportsRemoteOAuth: true,
    supportsStdio: true,
    skillsDiscovery: 'MCP skills/list + local agent skills',
    notes: 'Connect local models in LM Studio (~/.lmstudio/mcp.json) or AnythingLLM (anythingllm_mcp_servers.json).',
  },
];

function normalizeUrl(mcpUrl?: string): string {
  const trimmed = mcpUrl?.trim();
  return trimmed ? trimmed : DEFAULT_MCP_URL;
}

function yamlScalar(value: string): string {
  return /[\r\n"'\\#\s]|: /.test(value) ? JSON.stringify(value) : value;
}

function inlineUrl(value: string): string {
  return value.replace(/[\r\n]+/g, ' ');
}

function prettyJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/** Builds official-doc-verified MCP connection recipes for all 13+ supported hosts. */
export function buildHostRecipes(mcpUrl?: string): HostRecipe[] {
  const url = normalizeUrl(mcpUrl);
  const safeUrl = inlineUrl(url);
  const stdMcpJson = prettyJson({
    mcpServers: {
      linken: {
        command: 'npx',
        args: ['-y', NPX_PKG],
      },
    },
  });
  const remoteMcpJson = prettyJson({
    mcpServers: {
      linken: {
        url,
      },
    },
  });

  return [
    {
      id: 'claude',
      name: 'Claude Desktop (Chat, Cowork, Code)',
      configPath: 'claude_desktop_config.json',
      stdioCli: '/plugin install linken --marketplace Colorado-Startups/linken',
      remoteStep: `In Claude Desktop, open Customize -> Connectors -> Add custom connector and enter ${safeUrl}.`,
      stdioStep: `Run /plugin install linken --marketplace Colorado-Startups/linken, drag linken-v*.mcpb into Extensions, or add mcpServers.linken (${NPX_PKG}) to claude_desktop_config.json.`,
      remoteConfig: remoteMcpJson,
      stdioConfig: stdMcpJson,
    },
    {
      id: 'openai',
      name: 'OpenAI (ChatGPT Connectors & Codex CLI/Desktop)',
      configPath: '~/.codex/config.toml',
      remoteCli: `codex mcp add linken --url ${safeUrl}`,
      stdioCli: `codex mcp add linken -- npx -y ${NPX_PKG}`,
      remoteStep: `In ChatGPT Settings -> Apps & Connectors add ${safeUrl} (OAuth), or run: codex mcp add linken --url ${safeUrl}`,
      stdioStep: `Run: codex mcp add linken -- npx -y ${NPX_PKG} (or add mcp_servers.linken to ~/.codex/config.toml).`,
      remoteConfig: `[mcp_servers.linken]\nurl = ${JSON.stringify(url)}`,
      stdioConfig: `[mcp_servers.linken]\ncommand = "npx"\nargs = ["-y", "${NPX_PKG}"]`,
    },
    {
      id: 'xai',
      name: 'xAI (Grok Build)',
      configPath: '~/.grok/mcp.json',
      remoteCli: `grok mcp add linken --url ${safeUrl}`,
      stdioCli: `grok mcp add linken -- npx -y ${NPX_PKG}`,
      remoteStep: `In Grok Build MCP settings or ~/.grok/mcp.json, connect remote Streamable HTTP ${safeUrl}.`,
      stdioStep: `Run: grok mcp add linken -- npx -y ${NPX_PKG} (or add mcpServers.linken to ~/.grok/mcp.json).`,
      remoteConfig: remoteMcpJson,
      stdioConfig: stdMcpJson,
    },
    {
      id: 'antigravity',
      name: 'Antigravity / Gemini',
      configPath: '~/.gemini/config/mcp_config.json',
      remoteCli: `agy mcp add --type http linken ${safeUrl}`,
      stdioCli: `agy mcp add linken -- npx -y ${NPX_PKG}`,
      remoteStep: `Run: agy mcp add --type http linken ${safeUrl}`,
      stdioStep: `Run: agy mcp add linken -- npx -y ${NPX_PKG}`,
      remoteConfig: remoteMcpJson,
      stdioConfig: stdMcpJson,
    },
    {
      id: 'copilot',
      name: 'Microsoft 365 Copilot / GitHub Copilot',
      configPath: 'Teams Dev Portal / .vscode/mcp.json',
      remoteStep: `Register OAuth in Teams Dev Portal with a derived client secret, set server URL to ${safeUrl}, and upload the .zip package, or configure .vscode/mcp.json.`,
      stdioStep: `Register local stdio MCP running npx -y ${NPX_PKG} (command "npx", args ["-y", "${NPX_PKG}"]) in Copilot / .vscode/mcp.json.`,
      remoteConfig: remoteMcpJson,
      stdioConfig: stdMcpJson,
    },
    {
      id: 'devin',
      name: 'Devin Desktop / CLI',
      configPath: '~/.config/devin/mcp_config.json',
      remoteCli: `devin mcp add -s user linken ${safeUrl}`,
      stdioCli: `devin mcp add -s user linken -- npx -y ${NPX_PKG}`,
      remoteStep: `Run: devin mcp add -s user linken ${safeUrl}`,
      stdioStep: `Run: devin mcp add -s user linken -- npx -y ${NPX_PKG}`,
      remoteConfig: remoteMcpJson,
      stdioConfig: stdMcpJson,
    },
    {
      id: 'cursor',
      name: 'Cursor',
      configPath: '~/.cursor/mcp.json',
      remoteStep: `Add mcpServers.linken with { "url": ${JSON.stringify(url)} } in ~/.cursor/mcp.json (or Settings -> Tools & MCP).`,
      stdioStep: `Add mcpServers.linken with npx -y ${NPX_PKG} in ~/.cursor/mcp.json, or load .cursor-plugin/plugin.json.`,
      remoteConfig: remoteMcpJson,
      stdioConfig: stdMcpJson,
    },
    {
      id: 'windsurf',
      name: 'Windsurf',
      configPath: '~/.codeium/windsurf/mcp_config.json',
      remoteStep: `Add mcpServers.linken with serverUrl ${JSON.stringify(url)} in ~/.codeium/windsurf/mcp_config.json.`,
      stdioStep: `Add mcpServers.linken with command "npx" and args ["-y", "${NPX_PKG}"] in ~/.codeium/windsurf/mcp_config.json.`,
      remoteConfig: prettyJson({
        mcpServers: {
          linken: {
            serverUrl: url,
          },
        },
      }),
      stdioConfig: stdMcpJson,
    },
    {
      id: 'zed',
      name: 'Zed Desktop',
      configPath: '~/.config/zed/settings.json',
      remoteStep: `Add context_servers.linken with { "url": ${JSON.stringify(url)} } in ~/.config/zed/settings.json (omit headers for OAuth).`,
      stdioStep: `Add context_servers.linken with command "npx" and args ["-y", "${NPX_PKG}"] in ~/.config/zed/settings.json.`,
      remoteConfig: prettyJson({
        context_servers: {
          linken: {
            url,
          },
        },
      }),
      stdioConfig: prettyJson({
        context_servers: {
          linken: {
            command: 'npx',
            args: ['-y', NPX_PKG],
          },
        },
      }),
    },
    {
      id: 'opencode',
      name: 'OpenCode Desktop / CLI',
      configPath: '~/.config/opencode/opencode.json',
      remoteCli: `opencode mcp add --global --url ${safeUrl} linken`,
      stdioCli: `opencode mcp add --global linken -- npx -y ${NPX_PKG}`,
      remoteStep: `Run: opencode mcp add --global --url ${safeUrl} linken`,
      stdioStep: `Run: opencode mcp add --global linken -- npx -y ${NPX_PKG}`,
      remoteConfig: prettyJson({
        mcp: {
          linken: {
            type: 'remote',
            url,
          },
        },
      }),
      stdioConfig: prettyJson({
        mcp: {
          linken: {
            type: 'local',
            command: ['npx', '-y', NPX_PKG],
            environment: {},
          },
        },
      }),
    },
    {
      id: 'goose',
      name: 'Goose Desktop / CLI',
      configPath: '~/.config/goose/config.yaml',
      deeplink: `goose://extension?url=${encodeURIComponent(url)}&type=streamable_http&id=linken&name=Linken`,
      remoteStep: `Open the goose://extension deeplink or configure extensions.linken in ~/.config/goose/config.yaml using uri: ${yamlScalar(url)}.`,
      stdioStep: `Add extensions.linken with type: stdio, cmd: npx, and args: ["-y", "${NPX_PKG}"] in ~/.config/goose/config.yaml.`,
      remoteConfig: [
        'extensions:',
        '  linken:',
        '    name: Linken',
        '    type: streamable_http',
        `    uri: ${yamlScalar(url)}`,
        '    enabled: true',
      ].join('\n'),
      stdioConfig: [
        'extensions:',
        '  linken:',
        '    name: Linken',
        '    type: stdio',
        '    cmd: npx',
        '    args:',
        '      - "-y"',
        `      - ${JSON.stringify(NPX_PKG)}`,
        '    enabled: true',
      ].join('\n'),
    },
    {
      id: 'ollama',
      name: 'Ollama / Open WebUI',
      configPath: '~/.ollama/mcp_config.json',
      remoteCli: `ollmcp mcp add --transport http linken ${safeUrl}`,
      stdioCli: `ollmcp mcp add linken -- npx -y ${NPX_PKG}`,
      remoteStep: `Run: ollmcp mcp add --transport http linken ${safeUrl} (or add ${safeUrl} in Open WebUI External Tools).`,
      stdioStep: `Run: ollmcp mcp add linken -- npx -y ${NPX_PKG} (or pair via Open WebUI mcpo / OpenCode / Goose).`,
      remoteConfig: remoteMcpJson,
      stdioConfig: stdMcpJson,
    },
    {
      id: 'lmstudio',
      name: 'LM Studio / AnythingLLM',
      configPath: '~/.lmstudio/mcp.json',
      remoteStep: `Add mcpServers.linken with { "url": ${JSON.stringify(url)} } in ~/.lmstudio/mcp.json or AnythingLLM Agent MCP settings.`,
      stdioStep: `Add mcpServers.linken with command "npx" and args ["-y", "${NPX_PKG}"] in ~/.lmstudio/mcp.json or AnythingLLM anythingllm_mcp_servers.json.`,
      remoteConfig: remoteMcpJson,
      stdioConfig: stdMcpJson,
    },
  ];
}
