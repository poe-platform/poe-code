import { readFuseDirectory, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError, type InvocationCleanup } from "../../src/contracts/index.js";
import { openFileOutput, type FileOutputOpenOptions } from "../../src/contracts/filesystem-output.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test("review: delayed lookup cannot turn snapshotted wx into a collision overwrite", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/target", Uint8Array.of(7), { mode: 0o400 });
  const fs = backing;
  const entered = deferred(), release = deferred();
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (...args) => { entered.resolve(); await release.promise; return lookup(...args); };
  const options: FileOutputOpenOptions = { flag: "wx", mode: 0 };
  const opening = openFileOutput({ fs, signal: new AbortController().signal }, "/target", options);
  const checked = assert.rejects(opening, { code: "EEXIST" });
  await entered.promise;
  Object.assign(options, { flag: "w", mode: 0o777 });
  release.resolve();
  await checked;
  assert.deepEqual(await readFuseFile(backing, "/target"), Uint8Array.of(7));
  assert.equal((await statFusePath(backing, "/target")).mode! & 0o7777, 0o400);
});

test("review: exclusive cancellation drains lookup and never creates a file", async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = backing;
  const controller = new AbortController();
  const entered = deferred(), release = deferred();
  const cleanups: InvocationCleanup[] = [];
  let writers = 0, settled = false;
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (...args) => {
    assert.equal(cleanups.length, 1);
    entered.resolve();
    await release.promise;
    return lookup(...args);
  };
  fs.create = async () => { writers++; throw new Error("late acquisition must not create"); };
  const opening = openFileOutput({ fs, signal: controller.signal, registerCleanup: cleanup => { cleanups.push(cleanup); } }, "/target", { flag: "wx", mode: 0o600 });
  const checked = assert.rejects(opening, error => error === false);
  void opening.then(() => { settled = true; }, () => { settled = true; });
  await entered.promise;
  controller.abort(false);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  release.resolve();
  await checked;
  await Promise.all(cleanups.map(cleanup => cleanup()));
  assert.equal(writers, 0);
  assert.deepEqual(await readFuseDirectory(backing, "/"), []);
});

test("review: exclusive ENOTSUP after provider creation is never retried", async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = backing;
  const create = fs.create!.bind(fs);
  let creates = 0, writes = 0;
  fs.create = async (...args) => {
    creates++;
    const receipt = await create(...args);
    await fs.release(receipt.ino, receipt.fh);
    await fs.forget(receipt.ino, 1);
    throw new FsError("ENOTSUP");
  };
  fs.write = async () => { writes++; throw new Error("must not write through an unretained path"); };
  fs.append = async () => { writes++; throw new Error("must not append through an unretained path"); };
  await assert.rejects(openFileOutput({ fs, signal: new AbortController().signal }, "/target", { flag: "wx", mode: 0o600 }), { code: "ENOTSUP" });
  assert.equal(creates, 1);
  assert.equal(writes, 0);
  assert.deepEqual(await readFuseFile(backing, "/target"), new Uint8Array());
  assert.equal((await statFusePath(backing, "/target")).mode! & 0o7777, 0o600);
});

test("review: mode-zero creation writes through its admitted handle without chmod", async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = { ...backing, setattr: async () => { throw new Error("initial mode must not be emulated by setattr"); } };
  const target = await openFileOutput({ fs, signal: new AbortController().signal }, "/target", { flag: "wx", mode: 0 });
  await target.sink.write(Uint8Array.of(255, 0, 128));
  await target.finish();
  assert.equal((await statFusePath(backing, "/target")).mode! & 0o7777, 0);
  await setattrFusePath(backing, "/target", {mode:0o400});
  assert.deepEqual(await readFuseFile(backing, "/target"), Uint8Array.of(255, 0, 128));
});
