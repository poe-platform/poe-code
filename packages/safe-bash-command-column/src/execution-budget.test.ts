import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createColumnCommand } from "./index.js";
import { ColumnBudget, ColumnInputs } from "./internal.js";
import { settings } from "./options.js";

function context(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    command: "column", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource("x\n"),
    stdout: { async write() { assert.fail("unexpected output"); } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    ...overrides,
  };
}

for (const [mode, args, expected] of [
  ["table", ["-t"], "x\n"],
  ["list", [], "x\n"],
  ["JSON", ["-J", "-N", "A"], '{\n   "table": [\n      {\n         "a": "x"\n      }\n   ]\n}\n'],
] as const) {
  test(`${mode} checks the owning budget before pulling input or writing output`, async () => {
    const reason = new Error("owning budget");
    let checks = 0, pulls = 0;
    await assert.rejects(async () => createColumnCommand().execute(context({
      args,
      stdin: { async *[Symbol.asyncIterator]() { pulls++; yield Buffer.from("x\n"); } },
      checkBudget() { checks++; throw reason; },
    })), error => error === reason);
    assert.equal(checks, 1);
    assert.equal(pulls, 0);
  });

  test(`${mode} preserves exact output with an accepting owning budget`, async () => {
    let checks = 0, stdout = "";
    const result = await createColumnCommand().execute(context({
      args, checkBudget() { checks++; },
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    }));
    assert.equal(result.exitCode, 0);
    assert.ok(checks > 0);
    assert.equal(stdout, expected);
  });

  for (const abort of [false, true]) {
    test(`${mode} retires tiny-record input after later budget rejection (abort=${abort})`, async () => {
      const controller = new AbortController(), reason = new Error("owning budget");
      let pulls = 0, returns = 0, checks = 0;
      const cleanups: (() => void | Promise<void>)[] = [];
      await assert.rejects(async () => createColumnCommand().execute(context({
        args, signal: controller.signal,
        stdin: { [Symbol.asyncIterator]() { return {
          async next() { return ++pulls <= 32 ? { done: false, value: Buffer.from("x\n") } : { done: true, value: undefined }; },
          async return() { returns++; throw new Error("reader cleanup failure"); },
        }; } },
        registerCleanup(cleanup) { cleanups.push(cleanup); },
        checkBudget() {
          checks++;
          if (pulls < 4) return;
          if (abort) controller.abort(new Error("different signal reason"));
          throw reason;
        },
      })), error => error === reason);
      assert.ok(checks > 1);
      assert.equal(pulls, 4, "no next record after budget denial");
      assert.equal(returns, 1);
      await Promise.allSettled(cleanups.map(cleanup => cleanup()));
      assert.equal(returns, 1, "registered cleanup must not retire input twice");
    });
  }
}

test("the leaf work override checks admission and retains its own work limit", async () => {
  let checks = 0, denied = false;
  const reason = { budget: "execution" };
  const budget = new ColumnBudget(context({ checkBudget() { checks++; if (denied) throw reason; } }), settings({ limits: { maxSteps: 3 } }));
  try {
    await budget.work(2);
    await budget.step();
    assert.equal(checks, 2);
    assert.throws(() => budget.work(1), /column work limit/);
    denied = true;
    assert.throws(() => budget.work(0), error => error === reason);
    denied = false;
    assert.throws(() => budget.step(), error => error === reason);
  } finally { budget.dispose(); }
});

test("owning admission is checked again after the 2048-work host yield", async () => {
  const reason = new Error("after yield");
  let checks = 0;
  const budget = new ColumnBudget(context({ checkBudget() { if (++checks === 2) throw reason; } }), settings({}));
  try { await assert.rejects(async () => { await budget.work(2048); }, error => error === reason); }
  finally { budget.dispose(); }
  assert.equal(checks, 2);
});

test("owning rejection discards pending output and retires the owned filesystem scope once", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("x\n"));
  let releases = 0, forgets = 0, denied = false, stdout = "";
  const reason = new Error("owning budget");
  const inputs = new ColumnInputs(context({
    fs: {
      ...fs,
      async release(...args: Parameters<typeof fs.release>) { releases++; await fs.release(...args); },
      async forget(...args: Parameters<typeof fs.forget>) { forgets += args[1]; await fs.forget(...args); },
      async destroy() { assert.fail("borrowed filesystem destroyed"); },
    },
    checkBudget() { if (denied) throw reason; },
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
  }), settings({}));
  const scoped = inputs.budget.context.fs;
  const entry = await scoped.lookup(scoped.root, Buffer.from("input"));
  await scoped.open(entry.ino);
  inputs.budget.batchOutput = true;
  await inputs.budget.text("admitted");
  await inputs.budget.text("pending");
  assert.ok(inputs.budget.hasPendingOutput());
  denied = true;
  assert.throws(() => inputs.budget.work(1), error => error === reason);
  await inputs.close();
  await inputs.close();
  assert.equal(stdout, "admitted");
  assert.equal(releases, 1);
  assert.equal(forgets, 1);
  await assert.rejects(scoped.lookup(scoped.root, Buffer.from("input")), { code: "EBADF" });
});

for (const cancellation of ["pre-aborted", "host", "inherited checkpoint"] as const) {
  test(`owning admission preserves ${cancellation} cancellation`, async () => {
    const controller = new AbortController(), reason = new Error(cancellation);
    if (cancellation === "pre-aborted") controller.abort(reason);
    if (cancellation === "host") setImmediate(() => controller.abort(reason));
    if (cancellation === "inherited checkpoint") registerYieldCheckpoint(controller.signal, () => controller.abort(reason));
    await assert.rejects(async () => createColumnCommand().execute(context({
      signal: controller.signal, checkBudget() {}, stdin: toByteSource("x\n".repeat(512)),
    })), error => error === reason);
  });
}

test("budget rejection after an admitted output prefix stops later writes", async () => {
  let stdout = "", rejected = false;
  await assert.rejects(async () => createColumnCommand().execute(context({
    args: ["-t"], stdin: toByteSource("x y\na b\n"),
    checkBudget() { if (stdout) { rejected = true; throw undefined; } },
    stdout: { async write(bytes) { assert.equal(rejected, false); stdout += Buffer.from(bytes).toString(); } },
  })), error => error === undefined);
  assert.equal(rejected, true);
  assert.equal(stdout, "x");
});
