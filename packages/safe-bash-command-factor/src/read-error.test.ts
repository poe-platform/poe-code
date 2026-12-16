import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, createCommandArguments } from "safe-bash-contracts";
import { createFactorCommand } from "./index.js";

// GNU factor 9.7 flushes completed records when exiting after a stdin read error.
for (const [name, input, expected, readError] of [
  ["read error after a complete record", "12\n", "12: 2 2 3\n", true],
  ["read error after flushed and buffered records", "12\n".repeat(60), "12: 2 2 3\n".repeat(60), true],
  ["read error during the next token", "12\n15", "12: 2 2 3\n", true],
  ["normal EOF completes the last token", "12\n15", "12: 2 2 3\n15: 3 5\n", false],
] as const) {
  test(`factor preserves completed records: ${name}`, async () => {
    const values = createCommandArguments([]);
    let reads = 0, returns = 0, stdout = "", stderr = "";
    const result = await createFactorCommand().execute({
      command: "factor", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      stdin: {
        [Symbol.asyncIterator]() {
          return {
            async next() {
              if (++reads === 1) return { done: false as const, value: new TextEncoder().encode(input) };
              if (readError) throw new FsError("EIO");
              return { done: true as const, value: undefined };
            },
            async return() { returns++; return { done: true as const, value: undefined }; },
          };
        },
      },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(stdout, expected);
    assert.equal(result.exitCode, readError ? 1 : 0);
    assert.equal(stderr, readError ? "factor: standard input: Input/output error\n" : "");
    assert.equal(reads, 2);
    assert.equal(returns, readError ? 1 : 0);
  });
}

for (const mode of ["write failure", "cancellation", "output limit"] as const) {
  test(`factor read-error flush preserves ${mode}`, async () => {
    const values = createCommandArguments([]);
    const controller = new AbortController();
    const failure = new Error(mode);
    let reads = 0, returns = 0, writes = 0;
    const execution = createFactorCommand(mode === "output limit" ? { limits: { maxOutputBytes: 8 } } : {}).execute({
      command: "factor", args: values.args, argumentValues: values, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), signal: controller.signal,
      stdin: {
        [Symbol.asyncIterator]() {
          return {
            async next() {
              if (++reads === 1) return { done: false as const, value: new TextEncoder().encode("12\n") };
              if (mode === "cancellation") controller.abort(failure);
              throw new FsError("EIO");
            },
            async return() { returns++; return { done: true as const, value: undefined }; },
          };
        },
      },
      stdout: { async write() { writes++; throw failure; } },
      stderr: { async write(bytes) { assert.equal(new TextDecoder().decode(bytes), "factor: output bytes limit exceeded\n"); } },
    });
    if (mode === "output limit") {
      assert.equal((await execution).exitCode, 1);
    } else {
      await assert.rejects(async () => execution, error => {
        if (mode === "cancellation") assert.equal(error, failure);
        else {
          assert.ok(error instanceof AggregateError);
          assert.equal(error.errors[0].message, "standard input: Input/output error");
          assert.equal(error.errors[1], failure);
        }
        return true;
      });
    }
    assert.equal(writes, mode === "write failure" ? 1 : 0);
    assert.equal(returns, 1);
  });
}
