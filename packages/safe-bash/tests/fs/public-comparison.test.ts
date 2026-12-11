import assert from "node:assert/strict";
import test from "node:test";
import { FsError, createMemoryFuseFileSystem, createReadOnlyFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, readFuseFile, registerFuseIdentity, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { compareEntries } from "./public-comparison.js";

test("public readonly comparison preserves aliases, distinct storage and readonly views", async () => {
  const first = createMemoryFuseFileSystem();
  const second = createMemoryFuseFileSystem();
  await writeFuseFile(first, "/file", Uint8Array.of(1));
  await linkFusePath(first, "/file", "/alias");
  await writeFuseFile(second, "/file", Uint8Array.of(2));
  const readonly = createReadOnlyFuseFileSystem(first);
  try {
    assert.equal(await compareEntries(first, "/file", readonly, "/alias"), "same");
    assert.equal(await compareEntries(first, "/file", second, "/file"), "distinct");
    assert.deepEqual(await readFuseFile(first, "/file"), Uint8Array.of(1));
    assert.deepEqual(await readFuseFile(second, "/file"), Uint8Array.of(2));
  } finally { await readonly.destroy(); await first.destroy(); await second.destroy(); }
});

test("public readonly comparison preserves cancellation and errors without callbacks after abort", async () => {
  const filesystem = createMemoryFuseFileSystem();
  const peer = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/file", Uint8Array.of(1));
  await writeFuseFile(peer, "/file", Uint8Array.of(2));
  const reason = new FsError("EACCES");
  let calls = 0;
  registerFuseIdentity(filesystem, async (ino, options) => {
    calls++;
    assert.equal((await filesystem.getattr(ino, undefined, options)).size, 1n);
    throw reason;
  });
  try {
    const signal = AbortSignal.abort(reason);
    await assert.rejects(compareEntries(filesystem, "/file", filesystem, "/file", { signal }), error => error === reason);
    assert.equal(calls, 0);
    await assert.rejects(compareEntries(filesystem, "/file", peer, "/file"), error => error === reason);
    assert.equal(calls, 1);
  } finally { await filesystem.destroy(); await peer.destroy(); }
});
