// SPDX-License-Identifier: Apache-2.0
// Verified December 2026 AI host catalog and MCP connection recipe builder.
// Pure data with zero static node:* imports so Cloudflare Workers and browser bundles load it unchanged.

export type HostId =
  | 'devin'
  | 'claude'
  | 'antigravity'
  | 'zed'
  | 'opencode'
  | 'goose'
  | 'ollama'
  | 'copilot';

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

const DEFAULT_MCP_URL = 'https://linken.example.com/mcp';

export const AI_HOSTS: readonly HostInfo[] = [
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
    id: 'claude',
    name: 'Claude Desktop',
    category: 'desktop',
    configPath: 'claude_desktop_config.json',
    configKey: 'mcpServers.linken',
    supportsRemoteOAuth: true,
    supportsStdio: true,
    skillsDiscovery: 'Marketplace plugin skills or MCP skills/list across Chat, Cowork, and Code',
    notes: 'Connect remote OAuth via Customize -> Connectors -> Add custom connector, or install the plugin.',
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
    name: 'Ollama (ollmcp / OpenCode / Goose)',
    category: 'open_weight',
    configPath: '~/.ollama/mcp_config.json',
    configKey: 'mcpServers.linken',
    supportsRemoteOAuth: true,
    supportsStdio: true,
    skillsDiscovery: '.agents/skills/linken-*/SKILL.md + MCP skills/list',
    notes: 'Run open-weight local models via ollmcp, or route Ollama through OpenCode or Goose.',
  },
  {
    id: 'copilot',
    name: 'Microsoft 365 Copilot',
    category: 'enterprise',
    configPath: 'Teams Dev Portal / Copilot MCP settings',
    configKey: 'mcpServers.linken',
    supportsRemoteOAuth: true,
    supportsStdio: true,
    skillsDiscovery: 'MCP skills/list + manifest instructions',
    notes: 'Pair remote OAuth via Teams Dev Portal + derived secret + app .zip, or local stdio.',
  },
];

function normalizeUrl(mcpUrl?: string): string {
  const trimmed = mcpUrl?.trim();
  return trimmed ? trimmed : DEFAULT_MCP_URL;
}

function prettyJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/** Builds official-doc-verified MCP connection recipes for all eight supported hosts. */
export function buildHostRecipes(mcpUrl?: string): HostRecipe[] {
  const url = normalizeUrl(mcpUrl);
  const stdMcpJson = prettyJson({
    mcpServers: {
      linken: {
        command: 'npx',
        args: ['-y', 'linken'],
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
      id: 'devin',
      name: 'Devin Desktop / CLI',
      configPath: '~/.config/devin/mcp_config.json',
      remoteCli: `devin mcp add -s user linken ${url}`,
      stdioCli: 'devin mcp add -s user linken -- npx -y linken',
      remoteStep: `Run: devin mcp add -s user linken ${url}`,
      stdioStep: 'Run: devin mcp add -s user linken -- npx -y linken',
      remoteConfig: remoteMcpJson,
      stdioConfig: stdMcpJson,
    },
    {
      id: 'claude',
      name: 'Claude Desktop',
      configPath: 'claude_desktop_config.json',
      stdioCli: '/plugin install linken --marketplace Colorado-Startups/linken',
      remoteStep: `In Claude Desktop, open Customize -> Connectors -> Add custom connector and enter ${url}.`,
      stdioStep: 'Run /plugin install linken --marketplace Colorado-Startups/linken, or add mcpServers.linken to claude_desktop_config.json.',
      remoteConfig: remoteMcpJson,
      stdioConfig: stdMcpJson,
    },
    {
      id: 'antigravity',
      name: 'Antigravity / Gemini',
      configPath: '~/.gemini/config/mcp_config.json',
      remoteCli: `agy mcp add --type http linken ${url}`,
      stdioCli: 'agy mcp add linken -- npx -y linken',
      remoteStep: `Run: agy mcp add --type http linken ${url}`,
      stdioStep: 'Run: agy mcp add linken -- npx -y linken',
      remoteConfig: remoteMcpJson,
      stdioConfig: stdMcpJson,
    },
    {
      id: 'zed',
      name: 'Zed Desktop',
      configPath: '~/.config/zed/settings.json',
      remoteStep: `Add context_servers.linken with { "url": "${url}" } in ~/.config/zed/settings.json (omit headers for OAuth).`,
      stdioStep: 'Add context_servers.linken with command "npx" and args ["-y", "linken"] in ~/.config/zed/settings.json.',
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
            args: ['-y', 'linken'],
          },
        },
      }),
    },
    {
      id: 'opencode',
      name: 'OpenCode Desktop / CLI',
      configPath: '~/.config/opencode/opencode.json',
      remoteCli: `opencode mcp add --global --url ${url} linken`,
      stdioCli: 'opencode mcp add --global linken -- npx -y linken',
      remoteStep: `Run: opencode mcp add --global --url ${url} linken`,
      stdioStep: 'Run: opencode mcp add --global linken -- npx -y linken',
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
            command: ['npx', '-y', 'linken'],
            environment: {
              LINKEN_DRY_RUN: '0',
            },
          },
        },
      }),
    },
    {
      id: 'goose',
      name: 'Goose Desktop / CLI',
      configPath: '~/.config/goose/config.yaml',
      deeplink: `goose://extension?url=${encodeURIComponent(url)}&type=streamable_http&id=linken&name=Linken`,
      remoteStep: `Open the goose://extension deeplink or configure extensions.linken in ~/.config/goose/config.yaml using uri: ${url}.`,
      stdioStep: 'Add extensions.linken with type: stdio, cmd: npx, and args: ["-y", "linken"] in ~/.config/goose/config.yaml.',
      remoteConfig: [
        'extensions:',
        '  linken:',
        '    name: Linken',
        '    type: streamable_http',
        `    uri: ${url}`,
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
        '      - linken',
        '    enabled: true',
      ].join('\n'),
    },
    {
      id: 'ollama',
      name: 'Ollama (ollmcp / OpenCode / Goose)',
      configPath: '~/.ollama/mcp_config.json',
      remoteCli: `ollmcp mcp add --transport http linken ${url}`,
      stdioCli: 'ollmcp mcp add linken -- npx -y linken',
      remoteStep: `Run: ollmcp mcp add --transport http linken ${url} (or pair Ollama with OpenCode or Goose).`,
      stdioStep: 'Run: ollmcp mcp add linken -- npx -y linken',
      remoteConfig: remoteMcpJson,
      stdioConfig: stdMcpJson,
    },
    {
      id: 'copilot',
      name: 'Microsoft 365 Copilot',
      configPath: 'Teams Dev Portal / Copilot MCP settings',
      remoteStep: `Register OAuth in Teams Dev Portal with a derived client secret, set server URL to ${url}, and upload the .zip package.`,
      stdioStep: 'Register local stdio MCP running npx -y linken (command "npx", args ["-y", "linken"]).',
      remoteConfig: remoteMcpJson,
      stdioConfig: stdMcpJson,
    },
  ];
}
