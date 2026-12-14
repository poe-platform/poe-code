import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
} finally {
  await fs.destroy();
}
