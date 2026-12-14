import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { FsError, mkdirFusePath, openFuseFile, readFuseFile, removeFusePath, renameFusePath, writeFuseFile } from "@poe-platform/safe-fs/core";
import { openRealFuseFileSystem } from "@poe-platform/safe-fs/node";

const expected = await readFile(new URL("./package.json", import.meta.url));
const canceled = new Error("cancel installed native FUSE operation");
const signal = AbortSignal.abort(canceled);
const fs = await openRealFuseFileSystem(process.cwd());
try {
  const file = await openFuseFile(fs, "/package.json", { flag: "r" });
  try {
    await assert.rejects(fs.read(file.ino, file.fh, 0n, expected.length, { signal }),
      error => error === canceled, "Installed native FUSE read must preserve cancellation identity");
    assert.equal(await fs.seekEnd(file.ino, file.fh), BigInt(expected.length),
      "Installed native FUSE seek returned the wrong size");
    assert.deepEqual(await fs.read(file.ino, file.fh, 1n, expected.length), new Uint8Array(expected.subarray(1)),
      "Installed native FUSE positioned read returned the wrong bytes");
    assert.deepEqual(await fs.read(file.ino, file.fh, 0n, expected.length), new Uint8Array(expected),
      "Installed native FUSE reads must retain independent offsets");
  } finally {
    await file.release();
  }
  await assert.rejects(fs.read(file.ino, file.fh, 0n, 1),
    error => error instanceof FsError && error.code === "EBADF", "Installed native FUSE handle survived release");
  await assert.rejects(readFuseFile(fs, "/missing-native-consumer"),
    error => error instanceof FsError && error.code === "ENOENT", "Installed native FUSE lost canonical error identity");

  const expectedNames = await readdir(process.cwd());
  const directory = await fs.opendir(fs.root);
  try {
    await assert.rejects(fs.readdir(fs.root, directory, 0n, 1, { signal }),
      error => error === canceled, "Installed native FUSE directory read must preserve cancellation identity");
    const names = [];
    let offset = 0n;
    // The host listing bounds the loop even if native pagination never ends.
    for (let index = 0; index <= expectedNames.length; index++) {
      const page = await fs.readdir(fs.root, directory, offset, 1);
      assert.ok(page.entries.length <= 1, "Installed native FUSE directory exceeded its page size");
      assert.deepEqual(await fs.readdir(fs.root, directory, offset, 1), page,
        "Installed native FUSE directory cookie replay");
      for (const entry of page.entries) {
        assert.notEqual(entry.nextOffset, offset, "Installed native FUSE directory cookie must advance");
        names.push(new TextDecoder().decode(entry.name));
        offset = entry.nextOffset;
      }
      if (page.eof) break;
      assert.equal(page.entries.length, 1, "Installed native FUSE directory made no progress");
    }
    assert.deepEqual(names.sort(), expectedNames.sort(), "Installed native FUSE directory lost or repeated entries");
    assert.deepEqual(await fs.readdir(fs.root, directory, offset, 1), { entries: [], eof: true },
      "Installed native FUSE directory EOF");
  } finally {
    await fs.releasedir(fs.root, directory);
  }
  await assert.rejects(fs.readdir(fs.root, directory, 0n, 1),
    error => error instanceof FsError && error.code === "EBADF", "Installed native FUSE directory handle survived release");

  // Both runtimes use this same consumer sequentially; remove the fixture even on failure.
  await mkdirFusePath(fs, "/native-mutations");
  try {
    const encoder = new TextEncoder();
    const original = encoder.encode("original");
    const changed = encoder.encode("modified");
    const replacement = encoder.encode("replacement");
    await writeFuseFile(fs, "/native-mutations/file", original);
    const retained = await openFuseFile(fs, "/native-mutations/file", { flag: "r", access: "readwrite" });
    try {
      await renameFusePath(fs, "/native-mutations/file", "/native-mutations/renamed");
      await assert.rejects(readFuseFile(fs, "/native-mutations/file"),
        error => error instanceof FsError && error.code === "ENOENT", "Installed native FUSE rename left the old path");
      assert.deepEqual(await readFuseFile(fs, "/native-mutations/renamed"), original,
        "Installed native FUSE rename lost bytes");
      await removeFusePath(fs, "/native-mutations/renamed");
      await assert.rejects(readFuseFile(fs, "/native-mutations/renamed"),
        error => error instanceof FsError && error.code === "ENOENT", "Installed native FUSE unlink left the renamed path");
      await writeFuseFile(fs, "/native-mutations/file", replacement);
      await assert.rejects(fs.write(retained.ino, retained.fh, 0n, changed, { signal }),
        error => error === canceled, "Installed native FUSE write must preserve cancellation identity");
      assert.deepEqual(await fs.read(retained.ino, retained.fh, 0n, 64), original,
        "Installed native FUSE retained handle lost bytes after rename, unlink and path reuse");
      assert.equal(await fs.write(retained.ino, retained.fh, 0n, changed), changed.length,
        "Installed native FUSE retained handle returned the wrong write count");
      assert.deepEqual(await fs.read(retained.ino, retained.fh, 0n, 64), changed,
        "Installed native FUSE retained handle lost writes after unlink");
      assert.deepEqual(await readFuseFile(fs, "/native-mutations/file"), replacement,
        "Installed native FUSE retained writes changed the replacement file");
    } finally {
      await retained.release();
    }
    await assert.rejects(fs.read(retained.ino, retained.fh, 0n, 1),
      error => error instanceof FsError && error.code === "EBADF", "Installed native FUSE retained handle survived release");
  } finally {
    await removeFusePath(fs, "/native-mutations", { recursive: true });
  }
} finally {
  await fs.destroy();
}
