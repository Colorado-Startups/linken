// SPDX-License-Identifier: Apache-2.0
// The desk: the two things Linken does on the member's computer for a reply they send by hand. It puts text on the
// clipboard and opens a www.linkedin.com page in their browser. Nothing here sends anything: the member reads the
// reply, pastes it and presses Enter. Tests pass a fake desk.
//
// | OS      | Clipboard                                   | Browser                                   |
// | macOS   | /usr/bin/pbcopy                             | /usr/bin/open                             |
// | Windows | %SystemRoot%\System32\clip.exe, UTF-16      | rundll32.exe url.dll,FileProtocolHandler  |
// | Linux   | wl-copy, xclip or xsel, the first on PATH   | xdg-open                                  |
import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import { childEnv, LinkError } from './core.ts';

export interface Desk {
  copy: (text: string) => Promise<void>;
  open: (url: string) => Promise<void>;
}

type Env = Record<string, string | undefined>;

/** A command line: the program, its arguments, and what goes on its stdin. */
interface Command {
  cmd: string;
  args: string[];
  input?: string | Buffer;
}

/**
 * What a desk program needs from the session besides childEnv, none of it secret: the display and session bus on
 * Linux, the system folders on Windows. pbcopy reads UTF-8 only when LANG says so.
 */
const SESSION_VARS: Record<string, string[]> = {
  linux: ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_CURRENT_DESKTOP', 'XDG_DATA_DIRS'],
  win32: ['SystemRoot', 'windir', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP'],
};

/** The session variables of `platform` that `env` has. */
function sessionEnv(env: Env, platform: string): Record<string, string> {
  const kept: Record<string, string> = platform === 'darwin' ? { LANG: 'en_US.UTF-8' } : {};
  for (const name of SESSION_VARS[platform] ?? []) {
    const value = env[name];
    if (value) kept[name] = value;
  }
  return kept;
}

/** The first of `names` that is an executable file in a folder of `path`, or null. */
export function onPath(names: string[], path: string | undefined): string | null {
  for (const name of names) {
    for (const dir of (path ?? '').split(delimiter)) {
      if (!dir) continue;
      try {
        accessSync(join(dir, name), constants.X_OK);
        return join(dir, name);
      } catch {
        // Not here: try the next folder.
      }
    }
  }
  return null;
}

/** The clipboard command for `platform`, or null when Linux has none on PATH. */
export function copyCommand(text: string, env: Env, platform: string): Command | null {
  if (platform === 'darwin') return { cmd: '/usr/bin/pbcopy', args: [], input: text };
  if (platform === 'win32') {
    // clip.exe reads UTF-16 when the input starts with its byte order mark, so every character survives.
    const system = join(env.SystemRoot ?? 'C:\\Windows', 'System32');
    return { cmd: join(system, 'clip.exe'), args: [], input: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]) };
  }
  const wayland = env.WAYLAND_DISPLAY ? onPath(['wl-copy'], env.PATH) : null;
  if (wayland) return { cmd: wayland, args: [], input: text };
  const xclip = onPath(['xclip'], env.PATH);
  if (xclip) return { cmd: xclip, args: ['-selection', 'clipboard'], input: text };
  const xsel = onPath(['xsel'], env.PATH);
  if (xsel) return { cmd: xsel, args: ['--clipboard', '--input'], input: text };
  return null;
}

/** The command that opens `url` in the default browser on `platform`, or null when Linux has no xdg-open. */
export function openCommand(url: string, env: Env, platform: string): Command | null {
  if (platform === 'darwin') return { cmd: '/usr/bin/open', args: [url] };
  if (platform === 'win32') {
    // No shell: cmd's start would read & and ^ in the URL. The URL handler gets the URL as one argument.
    const system = join(env.SystemRoot ?? 'C:\\Windows', 'System32');
    return { cmd: join(system, 'rundll32.exe'), args: ['url.dll,FileProtocolHandler', url] };
  }
  const xdg = onPath(['xdg-open'], env.PATH);
  return xdg ? { cmd: xdg, args: [url] } : null;
}

/** The real desk for `platform`, default this one. Every program it starts gets childEnv and the session variables. */
export function systemDesk(env: Env, platform: string = process.platform): Desk {
  const run = ({ cmd, args, input = '' }: Command) =>
    new Promise<void>((done, fail) => {
      const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'], env: { ...childEnv(env), ...sessionEnv(env, platform) } });
      child.on('error', () => fail(new LinkError(`Could not start ${cmd}.`)));
      child.on('close', (code) => (code === 0 ? done() : fail(new LinkError(`${cmd} failed (exit ${code}).`))));
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  return {
    copy: (text) => {
      const command = copyCommand(text, env, platform);
      if (!command) return Promise.reject(new LinkError('No clipboard program found. Install wl-clipboard, xclip or xsel, or copy the text from this answer.'));
      return run(command);
    },
    open: (url) => {
      if (!url.startsWith('https://www.linkedin.com/')) return Promise.reject(new LinkError('Linken opens www.linkedin.com pages only.'));
      const command = openCommand(url, env, platform);
      if (!command) return Promise.reject(new LinkError(`No xdg-open found. Open ${url} in your browser.`));
      return run(command);
    },
  };
}

/** The macOS desk, kept for callers of the 1.x name. */
export const macDesk = (env: Env): Desk => systemDesk(env, 'darwin');
