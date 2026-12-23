import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from 'poe-code/safe-fs';
import assert from "node:assert/strict";
import { FsError } from "poe-code/safe-fs";
import { FsError as PublicFsError } from "@poe-platform/safe-fs/core";

assert.equal(PublicFsError, FsError);
const fs = createMemoryFuseFileSystem();
await writeFuseFile(fs, "/input", new TextEncoder().encode("hello"));
try {
  await writeFuseFile(fs, "/copy", await readFuseFile(fs, "/input"));
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/copy")), "hello");
  await assert.rejects(readFuseFile(fs, "/missing"), error => error instanceof FsError && error.code === "ENOENT" && error.errno < 0);
} finally {
  await fs.destroy();
}
console.log("Direct packed filesystem smoke passed");
