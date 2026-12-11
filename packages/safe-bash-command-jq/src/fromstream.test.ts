import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";
import reference from "./fixtures/fromstream.json" with { type: "json" };

for (const entry of reference.cases) test(`fromstream matches recorded ${reference.version}: ${JSON.stringify(entry.args)}`, async () => {
  const result = await run(entry.args, entry.input);
  assert.equal(result.exitCode, entry.status, result.stderr);
  assert.equal(result.stdout, entry.stdout);
  assert.equal(result.stderr, entry.stderr);
});

test("fromstream bounds reconstructed values even inside optional filters", async () => {
  const result = await run(["-cn", 'fromstream(([[100],1],[[100]]))?'], "", { limits: { maxCollectionSize: 10 } });
  assert.equal(result.exitCode, 5, result.stderr);
  assert.match(result.stderr, /maxCollectionSize/);
});
