import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { readFuseFile, readFuseFileStream, writeFuseFile, resolveFusePath } from "../../safe-fs/src/fs/fuse-runtime.js";
import { mkdirFusePath, renameFusePath, symlinkFusePath } from "../../safe-fs/src/fs/fuse-path-mutations.js";
const bytes = (value: string) => new TextEncoder().encode(value);

test("reads honor retained root through rename and refuse final symlinks on request", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/box");
  await writeFuseFile(fs, "/box/file", bytes("original"));
  await symlinkFusePath(fs, "/file", "/box/link");
  const root = await resolveFusePath(fs, "/box");
  await renameFusePath(fs, "/box", "/moved");
  await mkdirFusePath(fs, "/box");
  await writeFuseFile(fs, "/box/file", bytes("foreign"));
  assert.deepEqual(await readFuseFile(fs, "/link", { root: root.ino }), bytes("original"));
  const chunks = []; for await (const chunk of readFuseFileStream(fs, "/file", { root: root.ino })) chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), Buffer.from("original"));
  await assert.rejects(readFuseFile(fs, "/link", { root: root.ino, noFollow: true }), { code: "ELOOP" });
  await assert.rejects(readFuseFileStream(fs, "/link", { root: root.ino, noFollow: true }).next(), { code: "ELOOP" });
  await assert.rejects(readFuseFile(fs, "/../file", { root: root.ino }), { code: "EACCES" });
  await root.forget(); await fs.destroy();
});
