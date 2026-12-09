import assert from "node:assert/strict";
import { test } from "node:test";
import type { FuseFileSystem } from "../../safe-fs/src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../safe-fs/src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../../safe-fs/src/fs/overlay/index.js";
import { resolveFusePath, writeFuseFile } from "../../safe-fs/src/fs/fuse-runtime.js";
import { mkdirFusePath, renameFusePath, rmdirFusePath } from "../../safe-fs/src/fs/fuse-path-mutations.js";
const bytes = (s: string) => new TextEncoder().encode(s);
async function renamed(fs: FuseFileSystem) {
  await mkdirFusePath(fs, "/old/child", { recursive: true });
  const held = await resolveFusePath(fs, "/old/child");
  try {
    assert.deepEqual((await fs.getpath!(held.ino)).bytes(), bytes("/old/child"));
    await renameFusePath(fs, "/old", "/new");
    await mkdirFusePath(fs, "/old/child", { recursive: true });
    assert.deepEqual((await fs.getpath!(held.ino)).bytes(), bytes("/new/child"));
    await rmdirFusePath(fs, "/new/child");
    await assert.rejects(fs.getpath!(held.ino), { code: "ENOENT" });
  } finally { await held.forget(); }
  await assert.rejects(fs.getpath!(held.ino), { code: "EBADF" });
}
test("memory observes retained directory renames and removal", async () => {
  const fs = createMemoryFuseFileSystem();
  try { await renamed(fs); assert.deepEqual((await fs.getpath!(fs.root)).bytes(), bytes("/")); }
  finally { await fs.destroy(); }
  await assert.rejects(fs.getpath!(fs.root), { code: "EBADF" });
});
test("getpath rejects files, foreign authority and cancellation", async () => {
  const fs = createMemoryFuseFileSystem(), other = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", bytes("text"));
    const file = await resolveFusePath(fs, "/file");
    try {
      await assert.rejects(fs.getpath!(file.ino), { code: "ENOTDIR" });
      await assert.rejects(other.getpath!(file.ino), { code: "EBADF" });
      const cancel = new AbortController(); cancel.abort(Error("cancelled"));
      await assert.rejects(fs.getpath!(fs.root, { signal: cancel.signal }), /cancelled/);
    } finally { await file.forget(); }
  } finally { await fs.destroy(); await other.destroy(); }
});
test("mounts translate synthetic and backing directory names", async () => {
  const root = createMemoryFuseFileSystem(), child = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([{ path: "/", core: root }, { path: "/virtual/mounted", core: child }]);
  try {
    await mkdirFusePath(child, "/old");
    for (const path of ["/", "/virtual", "/virtual/mounted", "/virtual/mounted/old"]) {
      const held = await resolveFusePath(fs, path);
      try { assert.deepEqual((await fs.getpath!(held.ino)).bytes(), bytes(path)); }
      finally { await held.forget(); }
    }
    const held = await resolveFusePath(fs, "/virtual/mounted/old");
    try {
      await renameFusePath(child, "/old", "/new");
      assert.deepEqual((await fs.getpath!(held.ino)).bytes(), bytes("/virtual/mounted/new"));
    } finally { await held.forget(); }
  } finally { await fs.destroy(); await child.destroy(); await root.destroy(); }
});
test("overlay observes upper renames and rejects a hidden lower directory", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    await mkdirFusePath(lower, "/lower"); await renamed(fs);
    const held = await resolveFusePath(fs, "/lower");
    try {
      assert.deepEqual((await fs.getpath!(held.ino)).bytes(), bytes("/lower"));
      await rmdirFusePath(fs, "/lower"); await mkdirFusePath(fs, "/lower");
      await assert.rejects(fs.getpath!(held.ino), { code: "ENOENT" });
    } finally { await held.forget(); }
  } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); }
});
