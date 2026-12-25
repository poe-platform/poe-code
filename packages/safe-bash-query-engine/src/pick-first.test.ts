import assert from "node:assert/strict";
import { test } from "node:test";
import { createYqQuerySession } from "./query-core.js";

// Recorded jq 1.8.2 expectations; no native process is needed by the tests.
for (const [filter, input, expected] of [
  ["pick(first)", [1, 2], [[1]]],
  ["pick(first | first)", [[10, 20], 30], [[[10]]]],
  ["pick(first)", [], [[null]]],
  ["pick(first)", null, [[null]]],
  ["path(first)", [1, 2], [[0]]],
  ["first = 9", [1, 2], [[9, 2]]],
] as const) {
  test(`first is an index path: ${filter} on ${JSON.stringify(input)}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce(filter);
      const values = [];
      for await (const value of session.run(JSON.parse(JSON.stringify(input)))) {
        values.push(JSON.parse(await session.ownedWork.stringifyJson(value, { pretty: false, maxBytes: 1000, limitName: "maxValueBytes" })));
      }
      assert.deepEqual(values, expected);
    } finally { await session.close(); }
  });
}

for (const input of [{}, 3, true, "abc"]) {
  test(`first path rejects non-array input: ${JSON.stringify(input)}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce("pick(first)");
      await assert.rejects(session.run(input).next(), /cannot index/i);
    } finally { await session.close(); }
  });
}

for (const [filter, limit, value] of [
  ["[range(100) | null | pick(first)]", "maxSteps", 100],
  ["pick(first | first)", "maxDepth", 1],
] as const) {
  test(`first paths retain ${limit} accounting`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal, limits: { [limit]: value } });
    try {
      session.compileOnce(filter);
      await assert.rejects(session.run(null).next(), { message: `${limit} limit exceeded` });
    } finally { await session.close(); }
  });
}

test("first paths retain cancellation", async () => {
  const controller = new AbortController();
  const session = createYqQuerySession({ signal: controller.signal });
  try {
    session.compileOnce("pick(first | first)");
    const reason = new Error("cancelled");
    controller.abort(reason);
    await assert.rejects(session.run(null).next(), reason);
  } finally { await session.close(); }
});
