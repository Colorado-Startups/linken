// SPDX-License-Identifier: Apache-2.0
// December 2026 AI host catalog and MCP connection recipe builder across 13+ AI platforms. Recipes derive from official host documentation; they are recipe and schema proof, not end-to-end testing on every host.
// Pure data with zero static or dynamic node:* imports so Cloudflare Workers and browser bundles load it unchanged.

import { AI_CLIENTS, isAllowedAiClient, renderClientRecipe, type AiClientEntry } from '@colorado-startups/character-kit/registry';

export type HostId = string;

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

function configKeyFor(entry: AiClientEntry, id: HostId): string {
  if (id === 'xai' || id === 'copilot') return 'mcpServers.linken';
  if (entry.configFormat === 'toml') return 'mcp_servers.linken';
  if (entry.configFormat === 'yaml') return entry.remoteConfigKind === 'hermesYaml' ? 'mcp_servers.linken' : 'extensions.linken';
  if (entry.remoteConfigKind === 'openclawMcp') return 'mcp.servers.linken';
  const rendered = renderClientRecipe(entry, { slug: 'linken', name: 'Linken', mcpUrl: DEFAULT_MCP_URL });
  const topKey = Object.keys(JSON.parse(rendered.remoteConfig) as Record<string, unknown>)[0] ?? 'mcpServers';
  return `${topKey}.linken`;
}

const KIT_HOSTS: readonly AiClientEntry[] = AI_CLIENTS.filter(
  (c) => c.configFormat !== 'portal' && isAllowedAiClient(c.id) && isAllowedAiClient(c.name),
);

function resolveHostId(entry: AiClientEntry): HostId {
  if (entry.id === 'grok') return 'xai';
  if (entry.id.endsWith('-copilot')) return 'copilot';
  return entry.id;
}

function normalizeUrl(mcpUrl?: string): string {
  const trimmed = mcpUrl?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : DEFAULT_MCP_URL;
}

function inlineUrl(url: string): string {
  return url.replace(/[\r\n\t\s"'`\\]/g, '').trim() || DEFAULT_MCP_URL;
}

function yamlScalar(value: string): string {
  return /^[\w./:?&=%+-]+$/.test(value) ? value : JSON.stringify(value);
}

function prettyJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function toHostInfo(entry: AiClientEntry): HostInfo {
  const id = resolveHostId(entry);
  const category: HostInfo['category'] =
    id === 'copilot'
      ? 'enterprise'
      : entry.tier === 'oss-local' || id === 'lmstudio' || id === 'anythingllm' || id === 'ollama' || id === 'jan'
        ? 'open_weight'
        : entry.remoteCliTemplate
          ? 'desktop_and_cli'
          : 'desktop';
  const configPath = id === 'copilot' ? 'Teams Dev Portal / .vscode/mcp.json' : id === 'xai' ? '~/.grok/mcp.json' : entry.configPath;
  const name = id === 'copilot' ? 'Microsoft 365 Copilot / GitHub Copilot' : entry.name;
  return {
    id,
    name,
    category,
    configPath,
    configKey: configKeyFor(entry, id),
    supportsRemoteOAuth: entry.transports.includes('streamable-http'),
    supportsStdio: entry.transports.includes('stdio'),
    skillsDiscovery: entry.docUrl,
    notes: `Official MCP host doc, checked ${entry.checkedAt}`,
  };
}

export const AI_HOSTS: readonly HostInfo[] = KIT_HOSTS.map(toHostInfo);

/** Builds MCP connection recipes derived from official host documentation for all 13+ supported hosts. */
export function buildHostRecipes(mcpUrl?: string): HostRecipe[] {
  const url = normalizeUrl(mcpUrl);
  const safeUrl = inlineUrl(url);
  const stdMcpJson = prettyJson({ mcpServers: { linken: { command: 'npx', args: ['-y', NPX_PKG] } } });
  const remoteMcpJson = prettyJson({ mcpServers: { linken: { url } } });

  return KIT_HOSTS.map((entry): HostRecipe => {
    const id = resolveHostId(entry);
    const base = renderClientRecipe(entry, {
      slug: 'linken',
      name: 'Linken',
      mcpUrl: DEFAULT_MCP_URL,
      stdioPackage: NPX_PKG,
    });

    const remoteConfig =
      id === 'xai' || id === 'copilot'
        ? remoteMcpJson
        : entry.configFormat === 'yaml'
          ? entry.remoteConfigKind === 'hermesYaml'
            ? base.remoteConfig.replace(`url: ${JSON.stringify(DEFAULT_MCP_URL)}`, () => `url: ${yamlScalar(url)}`)
            : base.remoteConfig.replace(`uri: ${JSON.stringify(DEFAULT_MCP_URL)}`, () => `uri: ${yamlScalar(url)}`)
          : base.remoteConfig.replaceAll(JSON.stringify(DEFAULT_MCP_URL), () => JSON.stringify(url));

    const stdioConfig = id === 'xai' || id === 'copilot' ? stdMcpJson : (base.stdioConfig ?? stdMcpJson);
    const remoteCli = id === 'xai' ? `grok mcp add linken --url ${safeUrl}` : base.remoteCli?.replaceAll(DEFAULT_MCP_URL, () => safeUrl);
    const stdioCli = id === 'claude' ? '/plugin install linken --marketplace Colorado-Startups/linken' : base.stdioCli ?? undefined;
    const deeplink = base.deeplink ? base.deeplink.replaceAll(encodeURIComponent(DEFAULT_MCP_URL), () => encodeURIComponent(url)) : undefined;

    let configPath = entry.configPath;
    let name = entry.name;
    let remoteStep = base.steps.map((s) => s.replaceAll(DEFAULT_MCP_URL, () => safeUrl)).join(' ');
    let stdioStep = `Configure ${name} via ${configPath} running npx -y ${NPX_PKG}.`;

    if (id === 'claude') {
      remoteStep = `In Claude Desktop, open Customize -> Connectors -> Add custom connector and enter ${safeUrl}.`;
      stdioStep = `Run /plugin install linken --marketplace Colorado-Startups/linken, drag linken-v*.mcpb into Extensions, or add mcpServers.linken (${NPX_PKG}) to claude_desktop_config.json.`;
    } else if (id === 'xai') {
      configPath = '~/.grok/mcp.json';
      remoteStep = `In Grok Build MCP settings or ~/.grok/mcp.json, connect remote Streamable HTTP ${safeUrl}.`;
      stdioStep = `Run: grok mcp add linken -- npx -y ${NPX_PKG} (or add mcpServers.linken to ~/.grok/mcp.json).`;
    } else if (id === 'copilot') {
      name = 'Microsoft 365 Copilot / GitHub Copilot';
      configPath = 'Teams Dev Portal / .vscode/mcp.json';
      remoteStep = `Register OAuth in Teams Dev Portal with a derived client secret, set server URL to ${safeUrl}, and upload the .zip package, or configure .vscode/mcp.json.`;
      stdioStep = `Register local stdio MCP running npx -y ${NPX_PKG} (command "npx", args ["-y", "${NPX_PKG}"]) in Copilot / .vscode/mcp.json.`;
    } else if (id === 'cursor') {
      stdioStep = `Add mcpServers.linken with npx -y ${NPX_PKG} in ~/.cursor/mcp.json, or load .cursor-plugin/plugin.json.`;
    } else if (entry.aliases.includes('ollmcp')) {
      remoteStep = `${remoteCli ?? safeUrl} (or add ${safeUrl} in Open WebUI External Tools).`;
    } else if (id === 'anythingllm') {
      stdioStep = `Add mcpServers.linken with command "npx" and args ["-y", "${NPX_PKG}"] in ${configPath} or AnythingLLM anythingllm_mcp_servers.json.`;
    }

    return {
      id,
      name,
      configPath,
      ...(remoteCli ? { remoteCli } : {}),
      ...(stdioCli ? { stdioCli } : {}),
      remoteStep,
      stdioStep,
      remoteConfig,
      stdioConfig,
      ...(deeplink ? { deeplink } : {}),
    };
  });
}
