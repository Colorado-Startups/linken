// SPDX-License-Identifier: Apache-2.0
// Stages the playable 3-Adventure Lightbringer's Realm HUD + native Vault & Setup drawer into desktop-linux/dist-stage/.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const UI_FILES = ['game.css', 'api.js', 'dom.js', 'map.js', 'character-kit-audio.js', 'audio.js', 'adventure1.js', 'adventures23.js', 'game.js'];
const DESKTOP_FILES = ['approve.html', 'approve.js', 'styles.css', 'app.js', 'desktop-api.js'];

const VAULT_SECTION = `  <section id="desktopVaultPanel" class="panel hidden" aria-label="Desktop Vault and Setup">
    <div class="panel-head">
      <h2 class="panel-title">Desktop Vault &amp; Setup</h2>
      <span class="pill" id="statusLine">Ready</span>
    </div>
    <div class="cols-2">
      <div class="stat">
        <div class="panel-head"><strong>OS Keyring Secret Allowlist</strong><span class="pill" id="keyringSummary">Checking...</span></div>
        <div class="btn-row">
          <select id="secretKey" aria-label="Secret slot"><option value="linkedin-token">linkedin-token</option><option value="app-secret">app-secret</option></select>
          <input id="secretVal" type="password" placeholder="Enter secret value" autocomplete="off" aria-label="Secret value">
          <button type="button" class="btn-primary" id="secretSaveBtn">Save</button>
          <button type="button" class="btn-secondary" id="secretDeleteBtn">Delete</button>
          <button type="button" class="btn-danger" id="secretClearBtn">Clear All</button>
        </div>
        <div class="btn-row" id="secretGrid"></div>
      </div>
      <div class="stat">
        <div class="panel-head"><strong>Cloudflare Health-Smoke Worker</strong><span class="pill" id="cfStatus">Checking...</span></div>
        <div class="btn-row">
          <input id="cfClientId" type="text" placeholder="Cloudflare OAuth Client ID" autocomplete="off" aria-label="Cloudflare OAuth Client ID">
          <button type="button" class="btn-primary" id="cfConnectBtn">Connect OAuth</button>
          <button type="button" class="btn-secondary" id="cfAccountsBtn">List Accounts</button>
          <button type="button" class="btn-secondary" id="cfDisconnectBtn">Disconnect</button>
        </div>
        <div class="btn-row">
          <input id="cfAccountId" type="text" placeholder="Account ID (optional)" autocomplete="off" aria-label="Cloudflare Account ID">
          <input id="cfScriptName" type="text" value="linken-edge-health" placeholder="Worker script name" autocomplete="off" aria-label="Worker script name">
          <input id="cfD1Name" type="text" placeholder="D1 database name (optional)" autocomplete="off" aria-label="D1 database name">
        </div>
        <div class="btn-row">
          <label class="check-item"><input id="cfAttachAppSecret" type="checkbox"><span>Attach app-secret as APP_SECRET</span></label>
          <button type="button" class="btn-secondary" id="cfDeployBtn">Deploy Health-Smoke Worker</button>
        </div>
        <pre class="code-box hidden" id="cfOutput"></pre>
      </div>
      <div class="stat">
        <div class="panel-head"><strong>GitHub Private Vault (Device Flow)</strong><span class="pill" id="ghStatus">Checking...</span></div>
        <div class="btn-row">
          <input id="ghClientId" type="text" placeholder="GitHub App Client ID (Iv...)" autocomplete="off" aria-label="GitHub App Client ID">
          <button type="button" class="btn-primary" id="ghStartBtn">Start Sign-In</button>
          <button type="button" class="btn-secondary" id="ghPollBtn">Poll</button>
          <button type="button" class="btn-secondary" id="ghOrgsBtn">List Orgs</button>
          <button type="button" class="btn-secondary" id="ghDisconnectBtn">Disconnect</button>
        </div>
        <div class="btn-row">
          <input id="ghOwner" type="text" placeholder="Org/owner (optional)" autocomplete="off" aria-label="GitHub owner">
          <input id="ghRepoName" type="text" placeholder="Private repo name" autocomplete="off" aria-label="Private repository name">
          <button type="button" class="btn-secondary" id="ghCreateRepoBtn">Create Private Repo</button>
        </div>
        <pre class="code-box hidden" id="ghPrompt"></pre>
      </div>
      <div class="stat">
        <div class="panel-head"><strong>Local State, Recovery &amp; Export</strong><button type="button" class="btn-secondary" id="exportStateBtn">Export JSON</button></div>
        <div class="btn-row">
          <input id="stateNote" type="text" placeholder="Workspace label or worker URL" autocomplete="off" aria-label="Workspace note">
          <button type="button" class="btn-primary" id="saveStateBtn">Save State</button>
          <button type="button" class="btn-secondary" id="loadStateBtn">Load State</button>
          <button type="button" class="btn-danger" id="desktopResetStateBtn">Reset Local State</button>
        </div>
      </div>
    </div>
  </section>`;

function assertSafeBundle(dir: string): void {
  const walk = (cur: string): void => {
    for (const ent of readdirSync(cur, { withFileTypes: true })) {
      const full = join(cur, ent.name);
      if (ent.isDirectory()) { walk(full); continue; }
      if (!/\.(html|js)$/i.test(ent.name)) continue;
      const src = readFileSync(full, 'utf8');
      if (/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|\beval\s*\(|new\s+Function\b/i.test(src)) {
        throw new Error(`Unsafe HTML sink detected in ${full}`);
      }
      if (ent.name.endsWith('.html')) {
        if (/<style\b/i.test(src)) throw new Error(`Inline <style> detected in ${full}`);
        if (/<script(?![^>]*\ssrc=)/i.test(src)) throw new Error(`Inline <script> detected in ${full}`);
      }
    }
  };
  walk(dir);
}

/** Synthesizes desktop-linux/dist-stage/index.html from ui/index.html plus the Vault & Setup drawer. */
export function buildStagedIndexHtml(uiHtml: string): string {
  const vaultBtnAnchor = '<button class="btn-secondary" id="muteAudioBtn" type="button">SFX On</button>';
  if (!uiHtml.includes(vaultBtnAnchor)) throw new Error('Missing #muteAudioBtn anchor in ui/index.html');
  let html = uiHtml.replace(
    vaultBtnAnchor,
    '<button class="btn-secondary" id="vaultToggleBtn" type="button" aria-expanded="false" aria-controls="desktopVaultPanel">Vault &amp; Setup</button>\n      <button class="btn-secondary" id="muteAudioBtn" type="button">SFX On</button>',
  );
  if (!html.includes('</header>')) throw new Error('Missing </header> anchor in ui/index.html');
  html = html.replace('</header>', `</header>\n\n${VAULT_SECTION}`);
  const gameScriptAnchor = '<script type="module" src="/game.js"></script>';
  if (!html.includes(gameScriptAnchor)) throw new Error('Missing game.js script anchor in ui/index.html');
  html = html.replace(
    gameScriptAnchor,
    '<script type="module" src="/desktop-api.js"></script>\n<script type="module" src="/game.js"></script>\n<script defer src="/app.js"></script>',
  );
  return html;
}

/** Stages all 3-Adventure HUD assets and native Vault files into `outDir`. */
export function stageLinuxHud(outDir: string = join(ROOT, 'desktop-linux', 'dist-stage')): { outDir: string; files: string[] } {
  const uiDir = join(ROOT, 'ui');
  const deskDir = join(ROOT, 'desktop-linux', 'dist');
  if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const files: string[] = [];
  for (const name of UI_FILES) {
    cpSync(join(uiDir, name), join(outDir, name));
    files.push(name);
  }
  cpSync(join(uiDir, 'assets'), join(outDir, 'assets'), { recursive: true });
  files.push('assets/');

  for (const name of DESKTOP_FILES) {
    cpSync(join(deskDir, name), join(outDir, name));
    files.push(name);
  }

  const indexHtml = buildStagedIndexHtml(readFileSync(join(uiDir, 'index.html'), 'utf8'));
  writeFileSync(join(outDir, 'index.html'), indexHtml);
  files.push('index.html');

  assertSafeBundle(outDir);
  return { outDir, files };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(stageLinuxHud()));
}
