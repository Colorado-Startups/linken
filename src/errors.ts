// SPDX-License-Identifier: Apache-2.0
// LinkError, in a file that imports nothing, so code that also runs outside Node (src/export.ts, in the Linken app) can
// throw it. src/core.ts re-exports it for everything else.

export type LinkErrorCode = 'TOKEN_MISSING' | 'TOKEN_INVALID' | 'TOKEN_IN_ENV' | 'HELPER_ERROR' | 'API_ERROR' | 'HALTED';

/** A failure whose message is safe to show and names the fix. `status` is LinkedIn's HTTP status, when there was one. */
export class LinkError extends Error {
  status: number | undefined;
  code: LinkErrorCode | undefined;

  constructor(message: string, status?: number, code?: LinkErrorCode) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
