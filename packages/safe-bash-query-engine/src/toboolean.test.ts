import assert from "node:assert/strict";
import { test } from "node:test";
import type { Json } from "./limits.js";
import { createYqQuerySession } from "./query-core.js";

// Recorded jq 1.8.2 results; no reference executable is used by these tests.
test("toboolean converts exact boolean strings and preserves booleans", async () => {
  const session = createYqQuerySession({ signal: new AbortController().signal });
  try {
    session.compileOnce("map(toboolean)");
    const values = [];
    for await (const value of session.run(["false", "true", false, true])) values.push(value);
    assert.deepEqual(values, [[false, true, false, true]]);
  } finally { await session.close(); }
});

for (const [input, description] of [
  [null, "null (null)"], [0, "number (0)"], [1, "number (1)"],
  [[], "array ([])"], [{}, "object ({})"],
  ["", 'string ("")'], ["TRUE", 'string ("TRUE")'], ["False", 'string ("False")'],
  [" true", 'string (" true")'], ["false ", 'string ("false ")'],
  ["tru", 'string ("tru")'], ["falsex", 'string ("falsex")'],
  ["true\0", 'string ("true\\u0000")'], ["false\0x", 'string ("false\\u0000x")'],
  ["\0true", 'string ("\\u0000true")'],
] satisfies [Json, string][]) test(`toboolean rejects ${JSON.stringify(input)}`, async () => {
  const session = createYqQuerySession({ signal: new AbortController().signal });
  try {
    session.compileOnce("toboolean");
    await assert.rejects(session.run(input).next(), { message: `${description} cannot be parsed as a boolean` });
  } finally { await session.close(); }
});

test("toboolean errors can be caught and suppressed", async () => {
  const session = createYqQuerySession({ signal: new AbortController().signal });
  try {
    session.compileOnce('[map(toboolean?), map(try toboolean catch "invalid")]');
    const values = [];
    for await (const value of session.run(["false", null, "true"])) values.push(value);
    assert.deepEqual(values, [[[false, true], [false, "invalid", true]]]);
  } finally { await session.close(); }
});

test("toboolean retains query step limits and cancellation", async () => {
  const controller = new AbortController();
  const session = createYqQuerySession({ signal: controller.signal, limits: { maxSteps: 100 } });
  try {
    session.compileOnce("map(toboolean)");
    await assert.rejects(session.run(Array(100).fill("true")).next(), /maxSteps/);
    const reason = new Error("cancelled");
    controller.abort(reason);
    await assert.rejects(session.run([true]).next(), reason);
  } finally { await session.close(); }
});
