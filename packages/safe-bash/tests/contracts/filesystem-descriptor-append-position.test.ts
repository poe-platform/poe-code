import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError } from "@poe-code/safe-fs";
import type { InvocationCleanup } from "../../src/contracts/command.js";
import { openCommandFile } from "../../src/contracts/filesystem-descriptor.js";
import { bindFileOutputBudget, openFileOutput } from "../../src/contracts/filesystem-output.js";
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
async function fixture(options: { limit?: number; partial?: number; beforeWrite?: () => Promise<void>; release?: () => Promise<void> } = {}) {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/retained", Uint8Array.of(10, 11, 12, 13, 14, 15));
  const native = memory, controller = new AbortController(), cleanups: InvocationCleanup[] = [];
  const resource = { charged: 0, releases: 0, writes: [] as (bigint | "append")[] };
  const fs = { ...native,
    async write(ino: Parameters<NonNullable<typeof native.write>>[0], fh: Parameters<NonNullable<typeof native.write>>[1], offset: bigint, bytes: Uint8Array, controls = {}) {
      resource.writes.push(offset); await options.beforeWrite?.();
      return native.write!(ino, fh, offset, bytes.subarray(0, options.partial ?? bytes.length), controls);
    },
    async append(...args: Parameters<NonNullable<typeof native.append>>) {
      resource.writes.push("append"); await options.beforeWrite?.();
      return native.append!(args[0], args[1], args[2].subarray(0, options.partial ?? args[2].length), args[3]);
    },
    async release(...args: Parameters<typeof native.release>) { resource.releases++; await native.release(...args); await options.release?.(); },
  };
  const context = { fs, signal: controller.signal, registerCleanup(cleanup: InvocationCleanup) { cleanups.push(cleanup); } };
  bindFileOutputBudget(context, sink => sink, async (bytes, write) => {
    if (bytes.length > (options.limit ?? 32) - resource.charged) throw new Error("fixture quota");
    resource.charged += bytes.length;
    const count = await write(); resource.charged -= bytes.length - count; return count;
  });
  return { context, memory, controller, cleanups, resource };
}
const routes = [
  { name: "command", async open(host: Awaited<ReturnType<typeof fixture>>) {
    const descriptor = await openCommandFile(host.context, "/retained", { access: "readwrite", flag: "a" });
    return { descriptor, finish: descriptor.release };
  } },
  { name: "output", async open(host: Awaited<ReturnType<typeof fixture>>) {
    const output = await openFileOutput(host.context, "/retained", { flag: "a" });
    return { descriptor: output.descriptor, finish: () => output.finish() };
  } },
];
for (const route of routes) {
  test(`${route.name} explicit offsets stay independent of atomic append receipts`, async t => {
    const host = await fixture(), opened = await route.open(host);
    t.after(() => opened.finish());
    assert.equal(await opened.descriptor.write(1n, Uint8Array.of(40, 41)), 2);
    assert.deepEqual(await opened.descriptor.append(Uint8Array.of(50)), { count: 1, position: 7n });
    assert.equal(await opened.descriptor.write(0n, Uint8Array.of(60)), 1);
    assert.deepEqual(await readFuseFile(host.memory, "/retained"), Uint8Array.of(60, 40, 41, 13, 14, 15, 50));
    assert.deepEqual(host.resource.writes, [1n, "append", 0n]);
    assert.equal(host.resource.charged, 4);
  });
  test(`${route.name} partial native writes refund only unaccepted bytes`, async t => {
    const host = await fixture({ partial: 2, limit: 4 }), opened = await route.open(host);
    t.after(() => opened.finish());
    assert.equal(await opened.descriptor.write(1n, Uint8Array.of(20, 21, 22)), 2);
    assert.equal(host.resource.charged, 2);
    assert.deepEqual(await opened.descriptor.append(Uint8Array.of(30, 31)), { count: 2, position: 8n });
    assert.equal(host.resource.charged, 4);
    await assert.rejects(opened.descriptor.write(0n, Uint8Array.of(99)), /fixture quota/);
    assert.deepEqual(await readFuseFile(host.memory, "/retained"), Uint8Array.of(10, 20, 21, 13, 14, 15, 30, 31));
  });
  for (const reason of [undefined, null, false, 0, "", new FsError("EIO"), new FsError("ENOSPC")]) {
    test(`${route.name} native write failure ${String(reason)} retains its full charge`, async t => {
      const host = await fixture({ limit: 3, beforeWrite: async () => { throw reason; } }), opened = await route.open(host);
      t.after(() => opened.finish());
      await assert.rejects(opened.descriptor.write(0n, Uint8Array.of(1, 2, 3)), error => Object.is(error, reason));
      assert.equal(host.resource.charged, 3);
      assert.deepEqual(await readFuseFile(host.memory, "/retained"), Uint8Array.of(10, 11, 12, 13, 14, 15));
      await assert.rejects(opened.descriptor.write(0n, Uint8Array.of(4)), /fixture quota/);
      assert.equal(host.resource.writes.length, 1);
    });
  }
  for (const reason of [null, false, 0, ""]) {
    test(`${route.name} preadmission cancellation ${String(reason)} does not charge or retire`, async t => {
      const host = await fixture({ limit: 2 }), opened = await route.open(host), local = new AbortController();
      t.after(() => opened.finish()); local.abort(reason);
      await assert.rejects(opened.descriptor.write(0n, Uint8Array.of(1), { signal: local.signal }), error => Object.is(error, reason));
      assert.equal(host.resource.writes.length, 0); assert.equal(host.resource.charged, 0);
      assert.equal(await opened.descriptor.write(0n, Uint8Array.of(2, 3)), 2);
    });
    test(`${route.name} root cancellation ${String(reason)} drains admitted native writes`, async () => {
      const entered = deferred(), complete = deferred();
      const host = await fixture({ limit: 3, beforeWrite: async () => { entered.resolve(); await complete.promise; } }), opened = await route.open(host);
      const checked = assert.rejects(opened.descriptor.write(0n, Uint8Array.of(1, 2, 3)), error => Object.is(error, reason));
      await entered.promise; host.controller.abort(reason);
      assert.equal(host.resource.releases, 0);
      complete.resolve(); await checked;
      await Promise.allSettled([opened.finish(), ...host.cleanups.map(cleanup => cleanup())]);
      assert.equal(host.resource.releases, 1); assert.equal(host.resource.charged, 3);
      assert.deepEqual(await readFuseFile(host.memory, "/retained"), Uint8Array.of(10, 11, 12, 13, 14, 15));
    });
  }
  for (const reason of [undefined, null, false, 0, ""]) test(`${route.name} release failure ${String(reason)} preserves accepted bytes and acknowledgement`, async () => {
    const host = await fixture({ release: async () => { throw reason; } }), opened = await route.open(host);
    assert.equal(await opened.descriptor.write(1n, Uint8Array.of(1, 2)), 2);
    await assert.rejects(opened.finish(), error => Object.is(error, reason));
    assert.equal(host.resource.charged, 2);
    assert.deepEqual(await Promise.allSettled(host.cleanups.map(cleanup => cleanup())), [{ status: "rejected", reason }]);
    assert.equal(opened.descriptor.acknowledgeReleaseFailure(reason), true);
    await Promise.all(host.cleanups.map(cleanup => cleanup()));
    assert.equal(host.resource.releases, 1);
  });
}
test("append output shares its counted ledger with positioned writes and partial appends", async t => {
  const host = await fixture({ partial: 2, limit: 5 }), output = await openFileOutput(host.context, "/retained", { flag: "a" });
  t.after(() => output.finish());
  assert.equal(await output.descriptor.write(0n, Uint8Array.of(1, 2, 3)), 2);
  await output.sink.write(Uint8Array.of(4, 5, 6));
  assert.deepEqual(await readFuseFile(host.memory, "/retained"), Uint8Array.of(1, 2, 12, 13, 14, 15, 4, 5, 6));
  assert.deepEqual(host.resource.writes, [0n, "append", "append"]);
  assert.equal(host.resource.charged, 5);
});
