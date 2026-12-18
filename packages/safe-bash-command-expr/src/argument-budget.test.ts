import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, shellValueFromBytes, toByteSource, type ShellValue } from "safe-bash-contracts";
import { Budget, settings, type ExprLimits } from "./internal.js";

function budget(values: readonly ShellValue[], limits: Partial<ExprLimits>, signal = new AbortController().signal): Budget {
  const carrier = createCommandArguments(values);
  return new Budget({
    command: "expr", args: carrier.args, argumentValues: carrier, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal,
    stdout: { async write() {} }, stderr: { async write() {} },
  }, settings({ limits }));
}

for (const length of [16, 32]) {
  test(`expr rejects ${length} argument characters before scanning an exhausted work budget`, () => {
    const argument = "a".repeat(length);
    const work = budget([argument], { maxSteps: 1 });
    const charCodeAt = String.prototype.charCodeAt;
    let visits = 0;
    String.prototype.charCodeAt = function (index: number): number {
      if (this === argument) visits++;
      return charCodeAt.call(this, index);
    };
    try {
      assert.throws(() => work.arguments(), { message: "evaluation work limit exceeded", exitCode: 3 });
    } finally {
      String.prototype.charCodeAt = charCodeAt;
    }
    assert.equal(visits, 0);
  });
}

for (const [name, values, bytes, steps] of [
  ["ASCII", ["abc", "de"], 5, 7],
  ["multibyte", ["é", "😀"], 6, 5],
  ["raw bytes", [shellValueFromBytes(Uint8Array.of(255, 254))], 2, 3],
] as const) {
  test(`expr admits ${name} at exact argument byte and work limits`, () => {
    const work = budget(values, { maxArgumentBytes: bytes, maxSteps: steps });
    work.arguments();
    assert.equal(work.remaining(), 0);
    assert.throws(() => budget(values, { maxArgumentBytes: bytes - 1, maxSteps: steps }).arguments(), {
      message: "aggregate argument bytes limit exceeded", exitCode: 3,
    });
  });
}

test("expr retains cancellation before argument scanning", () => {
  const reason = new Error("cancelled");
  const work = budget(["abc"], { maxSteps: 1 }, AbortSignal.abort(reason));
  assert.throws(() => work.arguments(), error => error === reason);
});
