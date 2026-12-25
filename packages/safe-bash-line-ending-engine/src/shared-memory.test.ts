import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createLineEndingExecutor } from "./command.js";

function setup(t: TestContext, maximum = Infinity) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const caller = new AbortController();
  const requests: number[] = [], stdout: Uint8Array[] = [];
  let live = 0, reads = 0, closes = 0;
  const refused = new Error("shared memory refused");
  const context: CommandContext = {
    command: "line-endings", args: [], fs, cwd: "/", env: {}, signal: caller.signal,
    stdin: { async *[Symbol.asyncIterator]() {
      try {
        for (const text of ["abcd", "efgh", "\r\n"]) { reads++; yield Buffer.from(text); }
      } finally { closes++; }
    } },
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) {
      requests.push(bytes);
      if (live + bytes > maximum) throw refused;
      live += bytes;
      let released = false;
      return () => {
        assert.equal(released, false, "reservation released twice");
        released = true;
        live -= bytes;
      };
    } },
  };
  return { context, caller, requests, stdout, refused, get live() { return live; }, get reads() { return reads; }, get closes() { return closes; } };
}

for (const direction of ["dos2unix", "unix2dos"] as const) {
  test(`${direction} refuses shared memory before reading or publishing`, async t => {
    const run = setup(t, 3);
    await assert.rejects(async () => createLineEndingExecutor(direction, {})(run.context), error => error === run.refused);
    assert.deepEqual(run.requests, [16_384]);
    assert.equal(run.reads, 0);
    assert.equal(run.stdout.length, 0);
    assert.equal(run.live, 0);
  });
}

test("reader admission refuses its owned copy and releases the writer", async t => {
  const run = setup(t, 16_387);
  await assert.rejects(async () => createLineEndingExecutor("dos2unix", {})(run.context), error => error === run.refused);
  assert.deepEqual(run.requests, [16_384, 4]);
  assert.equal(run.reads, 1);
  assert.equal(run.closes, 1);
  assert.equal(run.stdout.length, 0);
  assert.equal(run.live, 0);
});

for (const outcome of ["success", "failure", "cancel"] as const) {
  test(`owned chunks remain charged through sink settlement and clean up on ${outcome}`, async t => {
    const run = setup(t);
    const reason = new Error("sink stopped");
    const execute = createLineEndingExecutor("dos2unix", {});
    const result = execute({ ...run.context, args: ["-q"], stdout: { async write(bytes) {
      run.stdout.push(bytes);
      const readerBytes = run.reads < 3 ? 4 : 2;
      assert.equal(run.live, 88 + 16_384 + readerBytes + bytes.length);
      await Promise.resolve();
      assert.equal(run.live, 88 + 16_384 + readerBytes + bytes.length);
      if (outcome === "cancel") run.caller.abort(reason);
      if (outcome !== "success") throw reason;
    } } });
    if (outcome === "success") assert.deepEqual(await result, { exitCode: 0 });
    else await assert.rejects(async () => result, error => error === reason);
    assert.equal(run.reads, outcome === "success" ? 3 : 1);
    assert.equal(Buffer.concat(run.stdout).toString(), outcome === "success" ? "abcdefgh\n" : "abcd");
    assert.equal(run.closes, 1);
    assert.equal(run.live, 0);
  });
}

test("flush admission refuses its copy before slicing or publishing", async t => {
  const run = setup(t, 16_388);
  const slice = t.mock.method(Uint8Array.prototype, "slice");
  await assert.rejects(async () => createLineEndingExecutor("dos2unix", {})(run.context), error => error === run.refused);
  assert.equal(slice.mock.callCount(), 0);
  assert.equal(run.stdout.length, 0);
  assert.equal(run.live, 0);
});

test("local limits still apply without a shared owner", async t => {
  const run = setup(t);
  const { memoryBudget: ignoredOwner, ...context } = run.context;
  assert.deepEqual(await createLineEndingExecutor("dos2unix", { limits: { maxBufferedBytes: 3 } })(context), { exitCode: 1 });
  assert.equal(run.stdout.length, 0);
  assert.deepEqual(await createLineEndingExecutor("unix2dos", {})(context), { exitCode: 0 });
  assert.equal(Buffer.concat(run.stdout).toString(), "abcdefgh\r\n");
});

test("cancellation during shared admission releases the reservation before allocation", async t => {
  const run = setup(t);
  const reason = new Error("admission cancelled");
  const owner = run.context.memoryBudget!;
  await assert.rejects(async () => createLineEndingExecutor("dos2unix", {})({
    ...run.context, memoryBudget: { reserve(bytes) {
      const release = owner.reserve(bytes);
      run.caller.abort(reason);
      return release;
    } },
  }), error => error === reason);
  assert.equal(run.live, 0);
  assert.equal(run.reads, 0);
  assert.equal(run.stdout.length, 0);
});

test("failed writer allocation releases its shared reservation", async t => {
  const run = setup(t);
  const reason = new Error("allocation failed");
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args) {
      if (args[0] === 16_384) { assert.equal(run.live, 16_384); throw reason; }
      return Reflect.construct(target, args);
    },
  }));
  await assert.rejects(async () => createLineEndingExecutor("dos2unix", {})(run.context), error => error === reason);
  assert.equal(run.live, 0);
  assert.equal(run.reads, 0);
});
