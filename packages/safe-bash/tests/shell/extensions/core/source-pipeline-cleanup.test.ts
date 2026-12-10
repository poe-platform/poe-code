import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { agentCommands } from "../../../../src/plugins/index.js";
import { Shell } from "../../../../src/shell/shell.js";

function intercept<Target extends object>(subject: Target, overrides: Partial<Target>): Target {
  return new Proxy(subject, { get(target, key) {
    if (Object.hasOwn(overrides, key)) return Reflect.get(overrides, key);
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function setup(close?: () => void | Promise<void>) {
  const memory = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(256 * 1024);
  for (let index = 0; index < bytes.length; index++) bytes[index] = [255, 0, 10, 65][index % 4]!;
  await writeFuseFile(memory, "/input", bytes);
  let opens = 0;
  let closes = 0;
  const core = memory;
  const input = await core.lookup(core.root, new TextEncoder().encode("input"));
  const fs = intercept(core, {
    async open(ino, options) {
      if (ino === input.ino) opens++;
      return core.open(ino, options);
    },
    async release(ino, handle) {
      await core.release(ino, handle);
      if (ino === input.ino) { closes++; await close?.(); }
    },
  });
  const shell = new Shell({ fs, limits: { maxWallClockMs: 2000 } }).use(agentCommands());
  return { shell, memory, bytes, cleanup: () => core.forget(input.ino, 1), counts: () => ({ opens, closes }) };
}

for (const scriptFile of [false, true]) {
  for (const pipefail of [false, true]) {
    test(`prepared pipeline input returns status and raw bytes: script=${scriptFile}, pipefail=${pipefail}`, { timeout: 3000 }, async context => {
      const { shell, memory, bytes, cleanup, counts } = await setup();
      context.after(async () => { await shell.dispose(); await cleanup(); });
      const script = `${pipefail ? "set -o pipefail; " : ""}cat </input | head -c32`;
      await writeFuseFile(memory, "/workflow.sh", new TextEncoder().encode(script));
      const result = await shell.exec(scriptFile ? "bash /workflow.sh" : script);
      assert.equal(result.exitCode, pipefail ? 141 : 0);
      assert.deepEqual(result.stdoutBytes, bytes.slice(0, 32));
      assert.deepEqual(result.stderrBytes, new Uint8Array());
      assert.deepEqual(counts(), { opens: 1, closes: 1 });
    });
  }

  test(`prepared pipeline input retains stage statuses and subsequent execution: script=${scriptFile}`, { timeout: 3000 }, async context => {
    const { shell, memory, bytes, cleanup, counts } = await setup();
    context.after(async () => { await shell.dispose(); await cleanup(); });
    const script = "set -e; cat </input | head -c32; printf '%s\\n' \"${PIPESTATUS[@]}\"; printf done";
    await writeFuseFile(memory, "/workflow.sh", new TextEncoder().encode(script));
    const result = await shell.exec(scriptFile ? "bash /workflow.sh" : script);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.stdoutBytes, new Uint8Array([...bytes.slice(0, 32), ...new TextEncoder().encode("141\n0\ndone")]));
    assert.deepEqual(result.stderrBytes, new Uint8Array());
    assert.deepEqual(counts(), { opens: 1, closes: 1 });
  });
}

for (const reason of [undefined, null, false, 0, "", new FsError("EIO"), new FsError("EPIPE")]) {
  test(`prepared pipeline input retains genuine close failure: ${String(reason)}`, { timeout: 3000 }, async context => {
    const { shell, cleanup, counts } = await setup(() => { throw reason; });
    context.after(async () => { await shell.dispose(); await cleanup(); });
    await assert.rejects(shell.exec("cat </input | head -c32"), error => Object.is(error, reason));
    assert.deepEqual(counts(), { opens: 1, closes: 1 });
  });
}

for (const reason of [null, false, 0, ""]) {
  test(`root cancellation during prepared pipeline cleanup retains falsey reason: ${String(reason)}`, { timeout: 3000 }, async context => {
    const controller = new AbortController();
    const { shell, cleanup, counts } = await setup(() => {
      controller.abort(reason);
      throw new FsError("EIO");
    });
    context.after(async () => { await shell.dispose(); await cleanup(); });
    await assert.rejects(shell.exec("cat </input | head -c32", { signal: controller.signal }), error => Object.is(error, reason));
    assert.deepEqual(counts(), { opens: 1, closes: 1 });
  });
}

test("prepared pipeline completion waits for cooperative descriptor teardown", { timeout: 3000 }, async context => {
  const entered = deferred();
  const release = deferred();
  const { shell, cleanup, counts } = await setup(async () => { entered.resolve(); await release.promise; });
  context.after(async () => { await shell.dispose(); await cleanup(); });
  let settled = false;
  const pending = shell.exec("cat </input | head -c32").finally(() => { settled = true; });
  void pending.catch(() => {});
  try {
    await entered.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(settled, false);
  } finally { release.resolve(); }
  const result = await pending;
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdoutBytes.length, 32);
  assert.deepEqual(result.stderrBytes, new Uint8Array());
  assert.deepEqual(counts(), { opens: 1, closes: 1 });
});
