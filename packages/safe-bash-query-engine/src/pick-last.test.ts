import assert from "node:assert/strict";
import { test } from "node:test";
import { createYqQuerySession } from "./query-core.js";

// Recorded jq expectations; tests never invoke a reference executable.
for (const [filter, input, expected] of [
  ["try pick(last) catch .", [1, 2], "Out of bounds negative array index"],
  ["try pick(last) catch .", [], "Out of bounds negative array index"],
  ["try pick(last) catch .", null, "Out of bounds negative array index"],
  ["try pick(.items | last) catch .", { items: [1, 2] }, "Out of bounds negative array index"],
  ["try pick(first | last) catch .", [[1, 2], [3, 4]], "Out of bounds negative array index"],
  ["path(last)", [1, 2], [-1]],
  ["path(.items | last)", { items: [1, 2] }, ["items", -1]],
  ["pick(first)", [1, 2], [1]],
  ["pick(first,last)", [1, 2], [2]],
  ["pick(.items | (first,last))", { items: [1, 2] }, { items: [2] }],
  ["last = 9", [1, 2], [1, 9]],
  ["last |= . + 1", [1, 2], [1, 3]],
  ["del(last)", [1, 2], [1]],
  ["(first,last) |= empty", [1, 2, 3], [2]],
] as const) {
  test(`last retains its negative path: ${filter} on ${JSON.stringify(input)}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce(filter);
      const values = [];
      for await (const value of session.run(JSON.parse(JSON.stringify(input)))) {
        values.push(JSON.parse(await session.ownedWork.stringifyJson(value, { pretty: false, maxBytes: 1000, limitName: "maxValueBytes" })));
      }
      assert.deepEqual(values, [expected]);
    } finally { await session.close(); }
  });
}

test("last paths retain step limits and cancellation", async () => {
  const controller = new AbortController();
  const session = createYqQuerySession({ signal: controller.signal, limits: { maxSteps: 100 } });
  try {
    session.compileOnce("[range(100) | [.] | pick(first,last)]");
    await assert.rejects(session.run(null).next(), { message: "maxSteps limit exceeded" });
    const reason = new Error("cancelled");
    controller.abort(reason);
    await assert.rejects(session.run(null).next(), reason);
  } finally { await session.close(); }
});
