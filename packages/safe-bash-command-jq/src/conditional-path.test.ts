import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

test("jq conditional assignment targets use the published query engine", async () => {
  const result = await run(["-ce", "(if .a then .b else .c end) = 1"], '{"a":true,"b":2,"c":3}');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '{"a":true,"b":1,"c":3}\n');
});

test("jq try assignment targets preserve successful paths before an error", async () => {
  const result = await run(["-c", "(try (.b, .a.x) catch empty) += 1"], '{"a":true,"b":2}');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '{"a":true,"b":3}\n');
});

test("jq try assignment targets cannot suppress resource limits", async () => {
  const result = await run(["-nc", "(try (if repeat(true) then .a else .b end) catch empty) = 1"], "", { limits: { maxSteps: 200 } });
  assert.equal(result.exitCode, 5);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "jq: maxSteps limit exceeded\n");
});
