import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { contents, memory, run } from "./helpers.js";

test("adversarial repeated-line unmatched rectangle rejects before oversized LCS allocation", { timeout: 5000 }, async () => {
  const before = `old-start\n${"same\n".repeat(2100)}old-end\n`;
  const after = `new-start\n${"same\n".repeat(2100)}new-end\n`;
  const started = performance.now();
  const result = await run("diff", ["-u", "old", "next"], await memory({ old: before, next: after }), "", { maxMatrixCells: 4_000_000 });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /matrix cell limit/u);
  assert.equal(result.stdout, "");
  console.log(`MATRIX_REPORT linesPerSide=2102 cells=4422609 limit=4000000 elapsedMs=${(performance.now() - started).toFixed(2)}`);
});

test("repeated-line rectangle within limit computes exact result and reverse", { timeout: 5000 }, async () => {
  const before = `old-start\n${"same\n".repeat(350)}old-end\n`;
  const after = `new-start\n${"same\n".repeat(350)}new-end\n`;
  const filesystem = await memory({ old: before, next: after, target: before });
  const started = performance.now();
  const result = await run("diff", ["-U1", "--label", "target", "--label", "target", "old", "next"], filesystem);
  assert.equal(result.exitCode, 1, result.stderr);
  const forward = await run("patch", [], filesystem, result.stdout);
  assert.equal(forward.exitCode, 0, forward.stderr);
  assert.equal(await contents(filesystem), after);
  const reverse = await run("patch", ["-R"], filesystem, result.stdout);
  assert.equal(reverse.exitCode, 0, reverse.stderr);
  assert.equal(await contents(filesystem), before);
  console.log(`REPETITION_REPORT linesPerSide=352 cells=124609 elapsedMs=${(performance.now() - started).toFixed(2)}`);
});

test("long compared lines exhaust charged work rather than allocating a large rectangle", { timeout: 5000 }, async () => {
  const before = `${"a".repeat(8192)}\n`.repeat(20);
  const after = `${"b".repeat(8192)}\n`.repeat(20);
  const result = await run("diff", ["-u", "old", "next"], await memory({ old: before, next: after }), "", { maxWork: 25_000 });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /work limit/u);
  assert.equal(result.stdout, "");
});

test("adversarial repetitive patch anchors terminate within an explicit work budget", { timeout: 5000 }, async () => {
  const before = "same\n".repeat(1500);
  const input = `--- target\n+++ target\n@@ -100,161 +100,161 @@\n${" same\n".repeat(80)}-absent\n+present\n${" same\n".repeat(80)}`;
  const filesystem = await memory({ target: before });
  const result = await run("patch", ["-F0"], filesystem, input, { maxWork: 10_000 });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /work limit/u);
  assert.equal(await contents(filesystem), before);
});

test("legacy asymmetric input charges retained copies and preserves GNU rejection effects", { timeout: 5000 }, async () => {
  const before = "same\n".repeat(1500);
  const input = `--- target\n+++ target\n@@ -1,81 +1,81 @@\n${" same\n".repeat(80)}-absent\n+present\n`;
  const filesystem = await memory({ target: before });
  // Indexing and required backup/publication copies share the work budget.
  const bounded = await run("patch", ["-F0"], filesystem, input, { maxWork: 10_000 });
  assert.equal(bounded.exitCode, 2);
  assert.equal(bounded.stderr, "patch: work limit exceeded\n");
  assert.equal(bounded.stdout, "");
  assert.equal(await contents(filesystem), before);
  assert.deepEqual((await readFuseDirectory(filesystem, "/work")).map(entry => Buffer.from(entry.name).toString()), ["target"]);
  const result = await run("patch", ["-F0"], filesystem, input);
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "patching file target\nHunk #1 FAILED at 1.\n1 out of 1 hunk FAILED -- saving rejects to file target.rej\n");
  assert.equal(await contents(filesystem), before);
  assert.equal(await contents(filesystem, "target.orig"), before);
  assert.equal(await contents(filesystem, "target.rej"), input);
  assert.deepEqual((await readFuseDirectory(filesystem, "/work")).map(entry => Buffer.from(entry.name).toString()), ["target", "target.orig", "target.rej"]);
});
