// SPDX-License-Identifier: Apache-2.0
// A small RFC 4180 CSV reader: quoted fields may hold commas, doubled quotes and line breaks.

/** The text of a quoted run that starts at `start`, just after its opening quote, the index after its closing quote, and whether it closed. */
function readQuoted(src: string, start: number): [string, number, boolean] {
  let text = '';
  let closed = false;
  let i = start;
  for (; i < src.length; i++) {
    if (src[i] !== '"') text += src[i];
    else if (src[i + 1] === '"') (text += '"', i++);
    else {
      closed = true;
      break;
    }
  }
  return [text, i + 1, closed];
}

/** Every non-blank row of `text`, plus whether quoting was well-formed with no dropped empty quoted records. */
function scanCsv(text: string): { rows: string[][]; wellFormed: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let wellFormed = true;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '"') {
      if (cell !== '') wellFormed = false;
      const [quotedText, next, closed] = readQuoted(src, i + 1);
      if (!closed || !/^(,|\r|\n|)$/.test(src[next] ?? '')) wellFormed = false;
      quoted = true;
      cell += quotedText;
      i = next - 1;
    } else if (c === ',') (row.push(cell), (cell = ''));
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      if (quoted && row.length === 0 && cell === '') wellFormed = false;
      row.push(cell);
      rows.push(row);
      (row = []), (cell = ''), (quoted = false);
    } else cell += c;
  }
  if (quoted && row.length === 0 && cell === '') wellFormed = false;
  if (cell !== '' || row.length > 0) (row.push(cell), rows.push(row));
  return { rows: rows.filter((r) => r.length > 1 || r[0] !== ''), wellFormed };
}

/** Every row of `text` as an array of cells. Handles a BOM, CRLF and a missing final newline. */
export function parseCsv(text: string): string[][] {
  return scanCsv(text).rows;
}

/** Parsed table with its lower-cased header, row objects, and RFC 4180 quoting health. */
export interface CsvTable {
  head: string[] | null;
  rows: Record<string, string>[];
  wellFormed: boolean;
}

/**
 * Parses `text` and finds the first header row containing a cell equal to `anchor` (case-insensitive), returning the
 * lower-cased header, row objects, and whether quoting was well-formed.
 */
export function parseTable(text: string, anchor: string): CsvTable {
  const { rows, wellFormed } = scanCsv(text);
  const at = rows.findIndex((r) => r.some((c) => c.trim().toLowerCase() === anchor.toLowerCase()));
  if (at < 0) return { head: null, rows: [], wellFormed };
  const head = rows[at].map((h) => h.trim().toLowerCase());
  return {
    head,
    rows: rows.slice(at + 1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()]))),
    wellFormed,
  };
}

/**
 * Rows as objects keyed by lower-cased header. The header is the first row that has a cell equal to `anchor`
 * (case-insensitive), so a preamble above it, like the "Notes:" block in Connections.csv, is skipped.
 */
export function records(text: string, anchor: string): Record<string, string>[] {
  return parseTable(text, anchor).rows;
}
