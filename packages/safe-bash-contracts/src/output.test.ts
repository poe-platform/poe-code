import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { outputFailure, type ByteSink } from "./io.js";
import { createOutputOperation } from "./output.js";
import * as fileOutput from "./filesystem-output-budget.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { openFileOutput } from "./filesystem-output.js";

test("independent file output preserves cleanup while bypassing shell byte admission", async () => {
  const memory = createMemoryFuseFileSystem();
  const cleanups: (() => void | Promise<void>)[] = [];
  const context = { fs: memory, signal: new AbortController().signal,
    registerCleanup(cleanup: () => void | Promise<void>) { cleanups.push(cleanup); } };
  const refused = new Error("shell output limit");
  fileOutput.bindFileOutputBudget(context, sink => sink, async () => { throw refused; });
  const output = await openFileOutput({ ...context, outputBudget: "independent" }, "/out", { flag: "w" });
  try {
    await output.sink.write(Uint8Array.of(1, 2, 3));
    await output.finish();
    assert.deepEqual(await readFuseFile(memory, "/out"), Uint8Array.of(1, 2, 3));
    assert.equal(cleanups.length, 1);
  } finally { for (const cleanup of cleanups) await cleanup(); }
});

test("file output preserves a context filesystem exposed by a nonenumerable getter", async () => {
  const memory = createMemoryFuseFileSystem();
  const context = { fs: memory, signal: new AbortController().signal };
  Object.defineProperty(context, "fs", { enumerable: false, get: () => memory });
  const output = await openFileOutput(context, "/out", { flag: "w" });
  await output.sink.write(Uint8Array.of(65));
  await output.finish();
  assert.deepEqual(await readFuseFile(memory, "/out"), Uint8Array.of(65));
});

for (const frozen of [false, true]) {
  test(`shared file output enforces its bound budget with frozen cleanup=${frozen}`, async () => {
    const context = { signal: new AbortController().signal,
      registerCleanup: frozen ? Object.freeze(() => {}) : () => {} };
    const refused = new Error("file output limit");
    const writes: Uint8Array[] = [];
    fileOutput.bindFileOutputBudget(context, destination => ({ async write(bytes) {
      if (bytes.length > 2) throw refused;
      await destination.write(bytes);
    } }));
    await fileOutput.writeFileOutput(context, new Uint8Array([1, 2]), async bytes => { writes.push(bytes); });
    await assert.rejects(fileOutput.writeFileOutput(context, new Uint8Array([1, 2, 3]), async bytes => { writes.push(bytes); }), error => error === refused);
    assert.deepEqual(writes, [new Uint8Array([1, 2])]);
  });
}

test("shared file output drains an admitted host write before preserving cancellation", async () => {
  const controller = new AbortController();
  const context = { signal: controller.signal, registerCleanup() {} };
  const host = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const retired = new Error("sink cancelled");
  let settled = false;
  fileOutput.bindFileOutputBudget(context, destination => ({ async write(bytes) {
    void destination.write(bytes);
    controller.abort(false);
    throw retired;
  } }));
  const writing = fileOutput.writeFileOutput(context, new Uint8Array([1]), async () => {
    started.resolve();
    await host.promise;
  });
  const outcome = assert.rejects(writing, error => error === false).then(() => { settled = true; });
  await started.promise;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  host.resolve();
  await outcome;
  assert.equal(settled, true);
});

for (const reason of [false, 0, undefined, new Error("source failed")]) {
  test(`output failure forwarding preserves its destination and reason: ${String(reason)}`, async () => {
    const seen: unknown[] = [];
    const destination: ByteSink = {
      async write() {},
      async [outputFailure](failure) {
        assert.equal(this, destination);
        seen.push(failure);
        throw failure;
      },
    };
    const operation = createOutputOperation({ signal: new AbortController().signal }, destination);
    try {
      await assert.rejects(operation.output[outputFailure]!(reason), failure => Object.is(failure, reason));
      assert.deepEqual(seen, [reason]);
    } finally { await operation.close(); }
  });
}

test("cancelled file output cleanup drains a successful release without adding a failure", async () => {
  const memory = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const callbacks: Array<() => void | Promise<void>> = [];
  const core = memory;
  let releases = 0;
  const output = await openFileOutput({
    fs: { ...core, async release(...args) { releases++; await core.release(...args); } },
    signal: controller.signal,
    registerCleanup: close => { callbacks.push(close); },
  }, "/out", { flag: "w" });
  await output.sink.write(Uint8Array.of(65));
  controller.abort(false);
  await Promise.all(callbacks.map(close => close()));
  await assert.rejects(output.finish(), reason => reason === false);
  assert.equal(releases, 1);
  assert.deepEqual(await readFuseFile(memory, "/out"), Uint8Array.of(65));
});
