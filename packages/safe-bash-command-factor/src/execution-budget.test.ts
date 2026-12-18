import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFactorCommand } from "./index.js";
import { FactorError, type FactorCommandsOptions } from "./internal.js";

function context(args: string[]): CommandContext {
  return {
    command: "factor", args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write() { assert.fail("unexpected output"); } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
  };
}

for (const [name, options] of [
  ["omitted", {}],
  ["undefined", { limits: { maxWork: undefined } }],
  ["Infinity", { limits: { maxWork: Infinity } }],
  ["finite", { limits: { maxWork: 10000 } }],
] satisfies [string, FactorCommandsOptions][]) {
  test(`factor checks the owning budget before admission with ${name} maxWork`, async () => {
    const sentinel = new Error("owning budget exhausted");
    let checks = 0;
    const execution = createFactorCommand(options).execute({
      ...context(["12"]),
      get args(): string[] { return assert.fail("arguments accessed before admission"); },
      checkBudget() { checks++; throw sentinel; },
    });
    await assert.rejects(async () => execution, error => error === sentinel);
    assert.equal(checks, 1);
  });

  test(`factor preserves output with an accepting owning budget and ${name} maxWork`, async () => {
    let checks = 0, stdout = "";
    const result = await createFactorCommand(options).execute({
      ...context(["12"]),
      checkBudget() { checks++; },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stdout, "12: 2 2 3\n");
    assert.ok(checks > 1);
  });

  test(`factor stops charged work with ${name} maxWork`, async () => {
    const sentinel = new Error("owning budget exhausted during work");
    let checks = 0;
    await assert.rejects(async () => createFactorCommand(options).execute({
      ...context(["4096"]),
      checkBudget() { if (++checks === 12) throw sentinel; },
    }), error => error === sentinel);
    assert.equal(checks, 12);
  });
}

for (const sentinel of [new Error("budget"), new FsError("EIO"), new FactorError("budget"), undefined]) {
  test(`factor stops input and closes its iterator on budget rejection: ${String(sentinel)}`, async () => {
    let reads = 0, returns = 0, rejections = 0;
    const execution = createFactorCommand().execute({
      ...context([]),
      checkBudget() {
        if (reads === 2) { rejections++; throw sentinel; }
      },
      stdin: {
        [Symbol.asyncIterator]() {
          return {
            async next() {
              reads++;
              return { done: false as const, value: new TextEncoder().encode(reads === 1 ? "12\n" : "15\n") };
            },
            async return() { returns++; return { done: true as const, value: undefined }; },
          };
        },
      },
    });
    await assert.rejects(async () => execution, error => error === sentinel);
    assert.equal(reads, 2);
    assert.equal(returns, 1);
    assert.equal(rejections, 1);
  });
}

test("factor retains the finite local work limit with an accepting owning budget", async () => {
  let checks = 0, stderr = "";
  const result = await createFactorCommand({ limits: { maxWork: 2 } }).execute({
    ...context(["12"]),
    checkBudget() { checks++; },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stderr, "factor: work limit exceeded\n");
  assert.ok(checks > 1);
});
