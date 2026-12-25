import assert from "node:assert/strict";
import { test } from "node:test";
import { createYqQuerySession } from "./query-core.js";
import { type Json } from "./limits.js";

// Recorded jq 1.8.2 results; no native reference runs in the tests.
for (const [input, expected] of [
  [[2024, 2, 15], ["2024-03-15T00:00:00Z 5 075", 1710460800]],
  [[2024, 8, 21], ["2024-09-21T00:00:00Z 6 265", 1726876800]],
  [[2024, 2, 15, 12], ["2024-03-15T12:00:00Z 5 075", 1710504000]],
  [[2024, 2, 15, 12, 34], ["2024-03-15T12:34:00Z 5 075", 1710506040]],
  [[2024, 2, 15, 12, 34, 56], ["2024-03-15T12:34:56Z 5 075", 1710506096]],
  [[2024, 2, 15, 12, 34, 56, 5], ["2024-03-15T12:34:56Z 5 075", 1710506096]],
  [[2024, 2, 15, 12, 34, 56, 5, 74], ["2024-03-15T12:34:56Z 5 075", 1710506096]],
] satisfies [Json, Json][]) test(`datetime defaults for ${JSON.stringify(input)}`, async () => {
  const session = createYqQuerySession({ signal: new AbortController().signal });
  try {
    session.compileOnce('[strftime("%FT%TZ %w %j"), mktime]');
    const values = [];
    for await (const value of session.run(input)) values.push(value);
    assert.deepEqual(values, [expected]);
  } finally { await session.close(); }
});

for (const filter of ['strftime("%F")', 'mktime']) {
  for (const input of [null, {}, "2024-03-15", [2024, 2, "15"], [2024, 2, 15, null], [2024, 2, 15, false], [2024, 2, 15, 0, 0, 0, 0, null]] satisfies Json[]) {
    test(`${filter} rejects malformed datetime ${JSON.stringify(input)}`, async () => {
      const session = createYqQuerySession({ signal: new AbortController().signal });
      try {
        session.compileOnce(filter);
        await assert.rejects(session.run(input).next(), { message: `${filter === 'mktime' ? 'mktime' : 'strftime/1'} requires parsed datetime inputs` });
      } finally { await session.close(); }
    });
  }
}

test("short datetimes preserve formatting limits and cancellation", async () => {
  const controller = new AbortController();
  const session = createYqQuerySession({ signal: controller.signal, limits: { maxValueBytes: 32 } });
  try {
    session.compileOnce('strftime("%Y%Y%Y%Y%Y%Y%Y%Y")');
    await assert.rejects(session.run([2024, 2, 15]).next(), { message: "maxValueBytes limit exceeded" });
    const reason = new Error("cancel datetime");
    controller.abort(reason);
    await assert.rejects(session.run([2024, 2, 15]).next(), reason);
  } finally { await session.close(); }
});
