// SPDX-License-Identifier: Apache-2.0
// The ledger: one JSON line per published post or comment, appended to the ledger table (src/state.ts) and never
// rewritten. It holds what was posted and where, never the token.
import { createHash } from 'node:crypto';
import { LinkError } from './core.ts';
import { appendLedgerLine, ledgerLines, storeWhere, type StateConfig } from './state.ts';

/** One published post. */
export interface LedgerEntry {
  /** When LinkedIn accepted the post, ISO 8601 in UTC. */
  time: string;
  kind: 'text' | 'image' | 'document' | 'comment';
  /** The post URN from LinkedIn's `x-restli-id` header. */
  urn: string;
  url: string;
  /** Length of the text as the caller gave it. */
  chars: number;
  /** SHA-256 of that text, hex. */
  sha256: string;
  /** The attached file's name, without its folder; null for a text post. */
  media: string | null;
}

/**
 * Appends the line for a post or comment that went out and says how that went: 'written', or why not. It never
 * throws, because the post is live by now and an error here would invite a second one. `text` is what was posted.
 */
export function recordLedger(config: StateConfig, entry: Omit<LedgerEntry, 'chars' | 'sha256'>, text: string): string {
  try {
    const { time, kind, urn, url, media } = entry;
    if (urn) {
      for (const existing of ledgerLines(config, 50)) {
        try {
          const parsed = JSON.parse(existing) as { kind?: string; urn?: string };
          if (parsed.kind === kind && parsed.urn === urn) return 'written';
        } catch { /* ignore unparseable historical lines */ }
      }
    }
    const line: LedgerEntry = { time, kind, urn, url, chars: text.length, sha256: createHash('sha256').update(text).digest('hex'), media };
    appendLedgerLine(config, JSON.stringify(line));
    return 'written';
  } catch (error) {
    // Linken's own errors (a corrupt 1.2 file, say) name the real cause. Any other error's text stays in the server.
    const why = error instanceof LinkError ? `: ${error.message}` : '';
    return `not written: could not append to the ledger in ${storeWhere(config)}${why}`;
  }
}

/** The last `count` lines, oldest first, each parsed; a line that is not JSON comes back as its text. None: none. */
export function lastLedgerLines(config: StateConfig, count: number): unknown[] {
  return ledgerLines(config, count).map((line) => {
    try {
      return JSON.parse(line) as unknown;
    } catch {
      return line;
    }
  });
}
