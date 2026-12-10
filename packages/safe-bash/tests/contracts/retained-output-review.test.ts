import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError } from "@poe-code/safe-fs";
import type { InvocationCleanup } from "../../src/contracts/command.js";
import { openCommandFile, type CommandFileDescriptor } from "../../src/contracts/filesystem-descriptor.js";
import { bindFileOutputBudget, openFileOutput } from "../../src/contracts/filesystem-output.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

const cancellableOperations: { name: string; invoke(descriptor: CommandFileDescriptor, signal: AbortSignal): Promise<unknown> }[] = [
  { name: "getattr", invoke: (descriptor, signal) => descriptor.getattr({ signal }) },
  { name: "read", invoke: (descriptor, signal) => descriptor.read(0n, 1, { signal }) },
  { name: "write", invoke: (descriptor, signal) => descriptor.write(0n, Uint8Array.of(99), { signal }) },
  { name: "setattr", invoke: (descriptor, signal) => descriptor.setattr({ size: 0n }, { signal }) },
  { name: "fsync", invoke: (descriptor, signal) => descriptor.fsync(false, { signal }) },
  { name: "data sync", invoke: (descriptor, signal) => descriptor.fsync(true, { signal }) },
  { name: "seekEnd", invoke: (descriptor, signal) => descriptor.seekEnd({ signal }) },
];

for (const operation of cancellableOperations) test(`retained output ${operation.name} preserves canonical operation cancellation after close`, async () => {
  const reasons = [false, 0, "", null];
  const outcomes: unknown[] = [];
  for (const reason of reasons) {
    const fs = createMemoryFuseFileSystem();
    const context = { fs: fs, signal: new AbortController().signal };
    const canonical = await openCommandFile(context, "/canonical", { flag: "w" });
    const target = await openFileOutput(context, "/out", { flag: "w" });
    assert.ok(target.descriptor);
    try {
      await canonical.release();
      await target.finish();
      const controller = new AbortController();
      controller.abort(reason);
      await assert.rejects(operation.invoke(canonical, controller.signal), error => Object.is(error, reason));
      outcomes.push(await operation.invoke(target.descriptor, controller.signal).then(
        () => ({ rejected: false }),
        (error: unknown) => ({ rejected: true, reason: error }),
      ));
    } finally { await Promise.allSettled([canonical.release(), target.finish()]); }
  }
  assert.deepEqual(outcomes, reasons.map(reason => ({ rejected: true, reason })));
});

const operations: { name: string; invoke(descriptor: CommandFileDescriptor): Promise<unknown> }[] = [
  { name: "write", invoke: descriptor => descriptor.write(0n, Uint8Array.of(99)) },
  { name: "setattr", invoke: descriptor => descriptor.setattr({ size: 0n }) },
  { name: "getattr", invoke: descriptor => descriptor.getattr() },
];

for (const closing of ["finish", "registered cleanup"]) for (const operation of operations) {
  test(`retained output closes exposed ${operation.name} admission during ${closing}, without cancelling admitted sink bytes`, async () => {
    const backing = createMemoryFuseFileSystem();
    const entered = deferred(), release = deferred();
    const cleanups: InvocationCleanup[] = [];
    let closes = 0, calls = 0, charged = 0;
    const requests: number[] = [];
    const fs: typeof backing = {
      ...backing,
      async write(ino, fh, position, bytes, forwarded) {
        assert.ok(cleanups.length > 0);
        calls++;
        requests.push(bytes.length);
        if (calls === 1) { entered.resolve(); await release.promise; }
        assert.ok(backing.write);
        return backing.write(ino, fh, position, calls === 1 ? bytes.subarray(0, Math.max(1, bytes.length - 1)) : bytes, forwarded);
      },
      async release(ino, fh) { closes++; await backing.release(ino, fh); },
    };
    const context = {
      fs, signal: new AbortController().signal,
      registerCleanup(cleanup: InvocationCleanup) { cleanups.push(cleanup); },
    };
    bindFileOutputBudget(context, () => { throw new Error("Unexpected legacy sink budget"); }, async (bytes, write) => {
      charged += bytes.length;
      const count = await write();
      charged -= bytes.length - count;
      return count;
    });
    const target = await openFileOutput(context, "/out", { flag: "w" });
    assert.ok(target.descriptor);
    const input = new Uint8Array(operation.name === "write" ? 65537 : 2).fill(97);
    const writing = target.sink.write(input);
    await entered.promise;
    const retirement = closing === "finish" ? target.finish() : Promise.resolve(cleanups[0]!());
    const late = operation.invoke(target.descriptor).then(
      () => ({ rejected: false, reason: undefined }),
      (reason: unknown) => ({ rejected: true, reason }),
    );
    try {
      await assert.rejects(target.sink.write(Uint8Array.of(100)), { code: "EBADF" });
      assert.equal(closes, 0);
      release.resolve();
      await Promise.all([writing, retirement]);
      const outcome = await late;
      assert.equal(outcome.rejected, true, `Exposed descriptor ${operation.name} was admitted after ${closing}`);
      assert.ok(outcome.reason instanceof FsError && outcome.reason.code === "EBADF");
      assert.deepEqual(await readFuseFile(backing, "/out"), input);
      assert.equal(charged, input.length);
      assert.ok(requests.every(length => length <= 65536));
      assert.equal(calls, 2);
      assert.equal(closes, 1);
    } finally {
      release.resolve();
      await Promise.allSettled([writing, retirement, late]);
      await Promise.allSettled(cleanups.map(async cleanup => cleanup()));
    }
  });
}
