// SPDX-License-Identifier: Apache-2.0
// A stand-in for a Durable Object's storage, on node:sqlite in memory, holding to the two rules of the real one that
// src/state.ts depends on: exec runs one statement and refuses transaction control, and transactionSync is the only
// way to group writes. Real workerd runs come from the server repo's CI; this one keeps Linken's own tests fast.
import { DatabaseSync } from 'node:sqlite';
import type { DurableStorage, SqlValue } from '../src/state.ts';

const CONTROL = /^\s*(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i;

/** Fresh, empty storage. Pass a database to reopen the same rows as a new object would after an eviction. */
export function fakeDurableStorage(db = new DatabaseSync(':memory:')): DurableStorage & { db: DatabaseSync } {
  let depth = 0;
  return {
    db,
    sql: {
      exec: (query: string, ...bindings: SqlValue[]) => {
        if (CONTROL.test(query)) throw new Error('SQL transaction statements are refused here: use transactionSync.');
        const statement = db.prepare(query);
        const rows = statement.columns().length > 0 ? (statement.all(...bindings) as Record<string, SqlValue>[]) : (statement.run(...bindings), []);
        return { toArray: () => rows };
      },
    },
    transactionSync: <T>(fn: () => T): T => {
      const mark = `fake${depth}`;
      db.exec(`SAVEPOINT ${mark}`);
      depth += 1;
      try {
        const result = fn();
        depth -= 1;
        db.exec(`RELEASE ${mark}`);
        return result;
      } catch (error) {
        depth -= 1;
        db.exec(`ROLLBACK TO ${mark}`);
        db.exec(`RELEASE ${mark}`);
        throw error;
      }
    },
  };
}

/** Throws a plain error, for a test that needs a write to fail. */
export function fail(): never {
  throw new Error('refused by the test');
}
