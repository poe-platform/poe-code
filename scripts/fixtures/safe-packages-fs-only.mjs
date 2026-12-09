import { writeFuseFile, readFuseFile } from '@poe-platform/safe-fs/core';
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { FsError, createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { createMemoryFuseFileSystem as directMemory } from "@poe-platform/safe-fs/fs/memory";
import { openRealFuseFileSystem } from "@poe-platform/safe-fs/node";

const require = createRequire(import.meta.url);
for (const dependency of ["poe-code", "@poe-platform/safe-js", "@poe-platform/safe-bash", "yaml", "jose"]) {
  assert.throws(() => require.resolve(dependency), { code: "MODULE_NOT_FOUND" });
}
assert.equal(createMemoryFuseFileSystem, directMemory);
const memory = createMemoryFuseFileSystem();
try {
  await writeFuseFile(memory, "/note", new TextEncoder().encode("standalone"));
  assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/note")), "standalone");
  await assert.rejects(readFuseFile(memory, "/missing"), error => error instanceof FsError && error.code === "ENOENT");
} finally { await memory.destroy(); }
const real = await openRealFuseFileSystem(process.cwd());
try {
  assert.ok((await readFuseFile(real, "/package.json")).length > 0);
  await assert.rejects(readFuseFile(real, "/missing"), error => error instanceof FsError && error.code === "ENOENT");
} finally { await real.destroy(); }
console.log("Standalone SafeFS: memory, Node adapter, error identity and no CLI/interpreter dependency passed");
