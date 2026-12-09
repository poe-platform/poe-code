import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { mkdirFusePath, rmdirFusePath, removeFusePath, renameFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
const bytes = (value: string) => new TextEncoder().encode(value);

for (const suffix of [".", ".."] as const) for (const operation of ["rmdir", "remove", "rename"] as const) test(`native ${operation} checks the parent before rejecting terminal ${suffix}`, async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", bytes("unchanged"));
  await mkdirFusePath(memory, "/directory");
  const mutate = (path: string) => operation === "rmdir" ? rmdirFusePath(memory, path)
    : operation === "remove" ? removeFusePath(memory, path, { recursive: true })
    : renameFusePath(memory, path, "/renamed");
  try {
    await assert.rejects(mutate(`/file/${suffix}`), { code: "ENOTDIR" });
    await assert.rejects(mutate(`/missing/${suffix}`), { code: "ENOENT" });
    await assert.rejects(mutate(`/directory/${suffix}`), { code: "EINVAL" });
    assert.deepEqual(await readFuseFile(memory, "/file"), bytes("unchanged"));
    assert.equal((await statFusePath(memory, "/directory")).type, "directory");
    await assert.rejects(statFusePath(memory, "/renamed"), { code: "ENOENT" });
  } finally { await memory.destroy(); }
});
