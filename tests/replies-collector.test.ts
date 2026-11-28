// SPDX-License-Identifier: Apache-2.0
// The Replies tab's collector, on 20 fictional comments: text is flagged, marks hold, answers go under the right comment,
// and a dry run sends and saves nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collect } from '../quality/collectors/replies/replies.mjs';

test('comments are flagged, marks hold, answers land under the right comment, and dry runs touch nothing', async () => {
  const m = await collect({ root: process.cwd() });
  for (const id of ['replies.dry_run_silent', 'replies.parent_right', 'replies.untrusted_flagged', 'replies.marks_hold']) assert.equal(m[id].value, 100, id);
  assert.ok(m['replies.item_tokens'].value <= 300, 'answers stay small');
  assert.ok(Number.isFinite(m['replies.add_ms'].value), 'the add is timed');
});
