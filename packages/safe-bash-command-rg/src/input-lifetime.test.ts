import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { collectBytes, toByteSource, type CommandContext } from "safe-bash-contracts";
import { fileInput } from "./input.js";
import { Limits } from "./shared.js";

async function fixture(t: TestContext) {
  const memory = createMemoryFuseFileSystem();
  t.after(() => memory.destroy());
  await writeFuseFile(memory, "/file", new Uint8Array(65537).fill(7));
  const cleanups = new Set<() => void | Promise<void>>();
  const controller = new AbortController();
  const signals: AbortSignal[] = [];
  let releases = 0;
  const fs = { ...memory,
    async read(...args: Parameters<typeof memory.read>) {
      signals.push(args[4]!.signal!);
      return memory.read(...args);
    },
    async release(...args: Parameters<typeof memory.release>) {
      releases++;
      await memory.release(...args);
    },
  };
  delete fs.openReadRange;
  delete fs.openSnapshot;
  const context = {
    fs, command: "rg", args: [], cwd: "/", env: {}, signal: controller.signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    registerCleanup() { assert.fail("scoped registration must take precedence"); },
    registerScopeCleanup(this: CommandContext, cleanup: () => void | Promise<void>) {
      assert.equal(this.fs, fs);
      cleanups.add(cleanup);
      return () => { cleanups.delete(cleanup); };
    },
  };
  return { context, cleanups, controller, signals, releases: () => releases };
}

for (const early of [false, true]) {
  test(`rg retires inherited scoped cleanup after ${early ? "early return" : "exhaustion"}`, async t => {
    const f = await fixture(t);
    const context = Object.create(f.context) as CommandContext;
    for (let index = 0; index < 3; index++) {
      const input = fileInput(context, "/file", new Limits(context, {}));
      assert.equal((await input.next()).value!.length, 65536);
      assert.equal(f.cleanups.size, 1);
      if (early) await input.return(undefined);
      else assert.equal((await collectBytes(input, { maxBytes: 2 })).length, 1);
      assert.equal(f.releases(), index + 1);
      assert.equal(f.cleanups.size, 0, "finished files must not accumulate scope callbacks");
    }
  });
}

for (const returned of [undefined, 17, () => assert.fail("public hook return must be ignored")]) {
  test(`rg supports inherited public cleanup returning ${typeof returned}`, async t => {
    const f = await fixture(t);
    const context: CommandContext = Object.create(f.context, {
      registerScopeCleanup: { value: undefined },
      registerCleanup: { value(this: CommandContext, cleanup: () => void | Promise<void>) {
        assert.equal(this, context);
        f.cleanups.add(cleanup);
        return returned;
      } },
    });
    assert.equal((await collectBytes(fileInput(context, "/file", new Limits(context, {})), { maxBytes: 70000 })).length, 65537);
    assert.equal(f.cleanups.size, 1);
    for (const cleanup of f.cleanups) await cleanup();
    assert.equal(f.releases(), 1);
    assert.ok(f.signals.every(signal => !signal.aborted), "retired callbacks must drop their stream capture");
  });
}

test("rg can read without either cleanup hook", async t => {
  const f = await fixture(t);
  const context: CommandContext = Object.create(f.context, {
    registerScopeCleanup: { value: undefined }, registerCleanup: { value: undefined },
  });
  for await (const chunk of fileInput(context, "/file", new Limits(context, {}))) {
    assert.equal(chunk.length, 65536);
    break;
  }
  assert.equal(f.releases(), 1);
});

for (const outcome of ["read", "release", "read and release", "file budget", "input budget", "early release"] as const) {
  test(`rg preserves ${outcome} failure while retiring completed cleanup`, async t => {
    const f = await fixture(t);
    const failure = new Error("read failed"), releaseFailure = new Error("release failed");
    if (outcome.startsWith("read")) f.context.fs.read = async () => { throw failure; };
    if (outcome.includes("release")) {
      const release = f.context.fs.release;
      f.context.fs.release = async (...args) => { await release(...args); throw releaseFailure; };
    }
    const context: CommandContext = outcome === "input budget"
      ? { ...f.context, inputBudget: { maxBytes: 1, check() { throw failure; } } } : f.context;
    const input = fileInput(context, "/file", new Limits(context, outcome === "file budget" ? { maxFileBytes: 1 } : {}));
    if (outcome === "early release") {
      await input.next();
      await assert.rejects(input.return(undefined), error => error === releaseFailure);
    } else {
      await assert.rejects(collectBytes(input, { maxBytes: 70000 }), error => outcome === "file budget"
        ? (error as Error).message.includes("input file byte limit exceeded")
        : error === (outcome === "release" ? releaseFailure : failure));
    }
    assert.equal(f.releases(), 1);
    assert.equal(f.cleanups.size, 0);
  });
}

test("rg keeps aborted cleanup until delayed handle release finishes", async t => {
  const f = await fixture(t);
  let finishRelease!: () => void;
  const released = new Promise<void>(resolve => { finishRelease = resolve; });
  t.after(() => finishRelease());
  const release = f.context.fs.release;
  f.context.fs.release = async (...args) => { await released; await release(...args); };
  const input = fileInput(f.context, "/file", new Limits(f.context, {}));
  await input.next();
  const failure = new Error("cancel read");
  f.controller.abort(failure);
  await assert.rejects(input.next(), error => error === failure);
  assert.equal(f.cleanups.size, 1);
  let closed = false;
  const closing = Promise.all([...f.cleanups].map(cleanup => cleanup())).then(() => { closed = true; });
  await setImmediate();
  assert.equal(closed, false);
  assert.equal(f.releases(), 0);
  finishRelease();
  await closing;
  assert.equal(f.releases(), 1);
});

for (const failing of [false, true]) {
  test(`rg scope closing during a pending read preserves ${failing ? "read failure" : "completion"}`, async t => {
    const f = await fixture(t);
    let finishRead!: () => void;
    const reading = new Promise<void>(resolve => { finishRead = resolve; });
    t.after(() => finishRead());
    const failure = new Error("read failed"), releaseFailure = new Error("release failed");
    f.context.fs.read = async () => {
      await reading;
      if (failing) throw failure;
      return Uint8Array.of(7);
    };
    const release = f.context.fs.release;
    f.context.fs.release = async (...args) => { await release(...args); if (failing) throw releaseFailure; };
    const input = fileInput(f.context, "/file", new Limits(f.context, {}));
    const pending = input.next();
    void pending.catch(() => {});
    await setImmediate();
    let closed = false;
    const closing = Promise.all([...f.cleanups].map(cleanup => cleanup())).then(() => { closed = true; });
    const checked = failing ? assert.rejects(pending, error => error === failure) : pending.then(result => assert.equal(result.done, true));
    const checkedClosing = failing ? assert.rejects(closing, error => error === releaseFailure) : closing;
    await setImmediate();
    assert.equal(closed, false);
    assert.equal(f.cleanups.size, 1);
    finishRead();
    await Promise.all([checked, checkedClosing]);
    assert.equal(f.releases(), 1);
    assert.equal(f.cleanups.size, 0);
  });
}
