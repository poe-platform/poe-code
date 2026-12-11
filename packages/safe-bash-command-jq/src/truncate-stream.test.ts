import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";
import reference from "./fixtures/truncate-stream.json" with { type: "json" };

for (const entry of reference.cases) test(`truncate-stream matches recorded ${reference.version}: ${JSON.stringify(entry.args)}`, async () => {
  const result = await run(entry.args, entry.input);
  assert.equal(result.exitCode, entry.status, result.stderr);
  assert.equal(result.stdout, entry.stdout);
  assert.equal(result.stderr, entry.stderr);
});
