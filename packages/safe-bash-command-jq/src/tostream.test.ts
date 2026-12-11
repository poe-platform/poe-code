import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";
import reference from "./fixtures/tostream.json" with { type: "json" };

for (const entry of reference.cases) test(`tostream matches recorded ${reference.version}: ${JSON.stringify(entry.args)}`, async () => {
  const result = await run(entry.args, entry.input);
  assert.equal(result.exitCode, entry.status, result.stderr);
  assert.equal(result.stdout, entry.stdout);
  assert.equal(result.stderr, entry.stderr);
});

test("tostream accounts for event values inside optional filters", async () => {
  const result = await run(["-c", "tostream?"], '{"a":{"b":{"c":1}}}', { limits: { maxCollectionSize: 2 } });
  assert.equal(result.exitCode, 5, result.stderr);
  assert.match(result.stderr, /maxCollectionSize/);
});
