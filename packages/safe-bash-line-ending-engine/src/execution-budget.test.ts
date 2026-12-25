import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { FsError, type CommandContext } from "safe-bash-contracts";
import { createLineEndingExecutor } from "./command.js";
import { Budget, LineEndingError, settings } from "./internal.js";

for (const reason of [new Error("caller refusal"), new FsError("ENOENT"), new LineEndingError("caller diagnostic"), undefined]) {
  test(`refusal after input acquisition preserves ${String(reason)} and closes input`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let reads = 0, returns = 0, refused = false;
    const context: CommandContext = {
      command: "dos2unix", args: [], cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      checkBudget() {
        if (reads && !refused) { refused = true; throw reason; }
      },
      stdin: { [Symbol.asyncIterator]() { return {
        async next() {
          reads++;
          return { done: false, get value(): Uint8Array { return assert.fail("accessed refused input bytes"); } };
        },
        async return() { returns++; return { done: true, value: undefined }; },
      }; } },
      stdout: { async write() { assert.fail("published refused input"); } },
      stderr: { async write() { assert.fail("reported caller refusal as a diagnostic"); } },
    };
    await assert.rejects(async () => createLineEndingExecutor("dos2unix", {})(context), error => Object.is(error, reason));
    assert.equal(reads, 1);
    assert.equal(returns, 1);
  });
}

test("caller refusal while reporting a local error keeps the caller reason", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("diagnostic budget refused");
  let refuse = false;
  await assert.rejects(async () => createLineEndingExecutor("dos2unix", {})({
    command: "dos2unix", args: ["--unsupported"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    checkBudget() { if (refuse) throw reason; },
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() {} },
    get stderr() {
      refuse = true;
      return { async write() { assert.fail("published refused diagnostic"); } };
    },
  }), error => error === reason);
});

test("caller filesystem error stops file conversion and releases staging without publication", async t => {
  const memory = createMemoryFuseFileSystem();
  t.after(() => memory.destroy());
  const original = Uint8Array.of(65, 13, 10);
  await writeFuseFile(memory, "/input", original);
  const fs = { ...memory };
  const handles = new Set<unknown>();
  const reason = new FsError("ENOENT");
  let read = false, refused = false, staged = false;
  fs.open = async (...args) => { const handle = await memory.open(...args); handles.add(handle); return handle; };
  fs.createAnonymous = async (...args) => {
    const file = await memory.createAnonymous!(...args);
    staged = true;
    handles.add(file.fh);
    return file;
  };
  fs.read = async (...args) => { const bytes = await memory.read(...args); read = true; return bytes; };
  fs.release = async (...args) => { handles.delete(args[1]); await memory.release(...args); };
  fs.publish = async () => { assert.fail("published after refusal"); };
  await assert.rejects(async () => createLineEndingExecutor("dos2unix", {})({
    command: "dos2unix", args: ["/input"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    checkBudget() { if (read && !refused) { refused = true; throw reason; } },
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() { assert.fail("unexpected output"); } },
    stderr: { async write() { assert.fail("swallowed caller filesystem error"); } },
  }), error => error === reason);
  assert.equal(staged, true);
  assert.equal(handles.size, 0);
  assert.deepEqual(await readFuseFile(memory, "/input"), original);
});

test("caller budget is checked again after a cooperative yield", async () => {
  let refuse = false;
  const reason = new Error("budget exhausted during yield");
  const signal = new AbortController().signal;
  const budget = new Budget({ checkBudget() { if (refuse) throw reason; } } as CommandContext,
    settings({}), signal, signal, { closed: false });
  const step = budget.step(1024);
  assert.ok(step);
  refuse = true;
  await assert.rejects(step, error => error === reason);
});
