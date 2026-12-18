import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.test-support.js";
import { evalSyncDiff } from "./sync.js";

for (const flag of ["-i", "-w"]) {
  for (const [name, left, right] of [
    ["leading BOM on left", "\ufeffa\n", "a\n"],
    ["leading BOM on right", "a\n", "\ufeffa\n"],
    ["interior BOM", "a\ufeffb\n", "ab\n"],
  ] as const) {
    test(`sync diff preserves ${name} with ${flag}`, async () => {
      const args = [flag, "-s", "left", "right"];
      const files: Record<string, Uint8Array> = { left: Buffer.from(left), right: Buffer.from(right) };
      const result = await run("diff", args, { files });
      assert.equal(result.exitCode, 1, result.stderr);
      assert.equal(result.stdout, `1c1\n< ${left}---\n> ${right}`);
      assert.equal(result.stderr, "");
      assert.equal(evalSyncDiff(undefined, args, path => files[path]), undefined);
    });
  }

  for (const [name, left, right] of [
    ["both leading BOMs", "\ufeffa\n", "\ufeffa\n"],
    ["ASCII equality", "a\n", "a\n"],
    ["normalized BOM equality", flag === "-i" ? "\ufeffA\n" : "\ufeff a \n", "\ufeffa\n"],
    ["normalized ASCII equality", flag === "-i" ? "A\n" : " a \n", "a\n"],
  ] as const) {
    test(`sync diff retains ${name} with ${flag}`, async () => {
      const args = [flag, "-s", "left", "right"];
      const files: Record<string, Uint8Array> = { left: Buffer.from(left), right: Buffer.from(right) };
      const result = await run("diff", args, { files });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "Files left and right are identical\n");
      assert.equal(result.stderr, "");
      assert.equal(evalSyncDiff(undefined, args, path => files[path]), result.stdout);
    });
  }
}
