import assert from "node:assert/strict";
import { test } from "node:test";
import { createYqQuerySession } from "./query-core.js";

test("flatten preserves the recorded jq 1.8.2 negative-depth caught value", async () => {
  const session = createYqQuerySession({ signal: new AbortController().signal });
  try {
    session.compileOnce("try flatten(-1) catch .");
    const values = [];
    for await (const value of session.run([0, [1], [[2]], [[[3]]]])) values.push(value);
    assert.deepEqual(values, ["flatten depth must not be negative"]);
  } finally { await session.close(); }
});
