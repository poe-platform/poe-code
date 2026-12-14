import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { FsError, openFuseFile, readFuseFile } from "@poe-platform/safe-fs/core";
import { openRealFuseFileSystem } from "@poe-platform/safe-fs/node";

const expected = await readFile(new URL("./package.json", import.meta.url));
const fs = await openRealFuseFileSystem(process.cwd());
try {
  const file = await openFuseFile(fs, "/package.json", { flag: "r" });
  try {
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
} finally {
  await fs.destroy();
}
