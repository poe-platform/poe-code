import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

// Exercise the published query engine through jq's output and status handling.
test("jq exposes joins and numeric selection filters", async () => {
  const result = await run(['-nc', '[(["a","missing"] | JOIN({a:10}; .)), [JOIN({a:10}; "a"; .)], [JOIN({a:10}; "a"; .; .[1])], ([0,1,"x"] | map(normals)), ([0,1,infinite,nan] | map(finites)), ([1,2] | INDEX(tostring))]']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '[[["a",10],["missing",null]],[["a",10]],[10],[1],[0,1,null],{"1":1,"2":2}]\n');
});

test("jq numeric filters preserve empty-result exit status", async () => {
  const result = await run(['-nce', '0 | normals']);
  assert.equal(result.exitCode, 4, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "");
});

test("jq joins retain resource-limit failures", async () => {
  const result = await run(['-nc', 'JOIN({}; 0; repeat("x"))'], "", { limits: { maxSteps: 200 } });
  assert.equal(result.exitCode, 5);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "jq: maxSteps limit exceeded\n");
});
