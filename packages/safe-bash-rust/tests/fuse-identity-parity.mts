import assert from "node:assert/strict";
import { test } from "node:test";
import * as host from "node:fs/promises";
import path from "node:path";
import type { FuseFileSystem } from "../../safe-fs/src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../safe-fs/src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../../safe-fs/src/fs/overlay/index.js";
import { openRealFuseFileSystem } from "../../safe-fs/src/fs/real/fuse.js";
import { scopeFuseFileSystem } from "../../safe-fs/src/fs/fuse-scoped.js";
import { compareFuseInodes } from "../../safe-fs/src/fs/fuse-identity.js";
import { resolveFusePath, writeFuseFile } from "../../safe-fs/src/fs/fuse-runtime.js";
import { linkFusePath, removeFusePath } from "../../safe-fs/src/fs/fuse-path-mutations.js";
const bytes = (s: string) => new TextEncoder().encode(s);
async function seed(fs: FuseFileSystem) {
  for (const name of ["/file", "/other"]) await writeFuseFile(fs, name, bytes("same"));
  await linkFusePath(fs, "/file", "/alias");
}
test("memory compares live inodes and rejects retired or foreign tokens", async () => {
  const fs = createMemoryFuseFileSystem(), foreign = createMemoryFuseFileSystem();
  try {
    await seed(fs);
    const file = await resolveFusePath(fs, "/file"), alias = await resolveFusePath(fs, "/alias"), other = await resolveFusePath(fs, "/other");
    try {
      assert.equal(await fs.sameInode!(file.ino, alias.ino), true);
      assert.equal(await fs.sameInode!(file.ino, other.ino), false);
      const cancel = new AbortController(); cancel.abort(Error("cancelled"));
      await assert.rejects(fs.sameInode!(file.ino, file.ino, { signal: cancel.signal }), /cancelled/);
      await assert.rejects(fs.sameInode!(file.ino, foreign.root), { code: "EBADF" });
      await removeFusePath(fs, "/file");
      assert.equal(await fs.sameInode!(file.ino, alias.ino), true);
    } finally { await file.forget(); await alias.forget(); await other.forget(); }
    await assert.rejects(fs.sameInode!(file.ino, file.ino), { code: "EBADF" });
  } finally { await fs.destroy(); await foreign.destroy(); }
  await assert.rejects(fs.sameInode!(fs.root, fs.root), { code: "EBADF" });
});
test("mount compares aliases across separate views and distinct storage", async () => {
  const root = createMemoryFuseFileSystem(), core = createMemoryFuseFileSystem(), separate = createMemoryFuseFileSystem();
  const first = scopeFuseFileSystem(core, () => {}, new AbortController().signal), second = scopeFuseFileSystem(core, () => {}, new AbortController().signal);
  const fs = createMountFuseFileSystem([
    { path: "/", core: root },
    { path: "/first", core: first }, { path: "/second", core: second, readOnly: true }, { path: "/separate", core: separate },
  ]);
  try {
    await seed(core); await seed(separate);
    const file = await resolveFusePath(fs, "/first/file"), alias = await resolveFusePath(fs, "/second/alias"), other = await resolveFusePath(fs, "/separate/file");
    try {
      assert.notEqual(file.ino, alias.ino);
      assert.equal(await fs.sameInode!(file.ino, alias.ino), true);
      assert.equal(await fs.sameInode!(file.ino, other.ino), false);
      assert.equal(await fs.sameInode!(fs.root, file.ino), false);
      assert.equal(await fs.sameInode!(fs.root, fs.root), true);
    } finally { await file.forget(); await alias.forget(); await other.forget(); }
  } finally { await fs.destroy(); await first.destroy(); await second.destroy(); await core.destroy(); await separate.destroy(); await root.destroy(); }
});
test("overlay identity tracks copy-up without reusing the lower identity", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    await writeFuseFile(lower, "/file", bytes("same"));
    const visible = await resolveFusePath(fs, "/file"), backing = await resolveFusePath(lower, "/file");
    try {
      assert.equal(await compareFuseInodes(fs, visible.ino, lower, backing.ino, {}), true);
      await writeFuseFile(fs, "/file", bytes("edit"));
      assert.equal(await compareFuseInodes(fs, visible.ino, lower, backing.ino, {}), false);
      const copied = await resolveFusePath(upper, "/file");
      try { assert.equal(await compareFuseInodes(fs, visible.ino, upper, copied.ino, {}), true); }
      finally { await copied.forget(); }
    } finally { await visible.forget(); await backing.forget(); }
  } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); }
});
test("real views compare retained hardlinks and replacement inodes", async () => {
  const parent = path.resolve("out/fuse-identity-tests");
  await host.mkdir(parent, { recursive: true });
  const directory = await host.mkdtemp(path.join(parent, "ts-"));
  try {
    await host.writeFile(path.join(directory, "file"), "same");
    await host.link(path.join(directory, "file"), path.join(directory, "alias"));
    const first = await openRealFuseFileSystem(directory), second = await openRealFuseFileSystem(directory);
    try {
      const file = await resolveFusePath(first, "/file"), alias = await resolveFusePath(second, "/alias");
      try {
        assert.equal(await compareFuseInodes(first, file.ino, second, alias.ino, {}), true);
        await host.unlink(path.join(directory, "file")); await host.writeFile(path.join(directory, "file"), "same");
        const replaced = await resolveFusePath(second, "/file");
        try { assert.equal(await compareFuseInodes(first, file.ino, second, replaced.ino, {}), false); }
        finally { await replaced.forget(); }
        assert.equal(await compareFuseInodes(first, file.ino, second, alias.ino, {}), true);
      } finally { await file.forget(); await alias.forget(); }
    } finally { await first.destroy(); await second.destroy(); }
  } finally { await host.rm(directory, { recursive: true }); }
});
test("unqualified metadata does not prove storage identity", async () => {
  const storage = createMemoryFuseFileSystem();
  const fs: FuseFileSystem = { ...storage, sameInode: undefined,
    async getattr(...args) { return { ...await storage.getattr(...args), dev: 1n, ino: 1n }; } };
  try {
    await seed(storage);
    const file = await resolveFusePath(fs, "/file"), other = await resolveFusePath(fs, "/other");
    try {
      assert.equal(await compareFuseInodes(fs, file.ino, fs, other.ino, {}), undefined);
      assert.equal(await compareFuseInodes(fs, file.ino, fs, file.ino, {}), true);
      assert.equal(await compareFuseInodes(fs, file.ino, storage, file.ino, {}), undefined);
      const mounted = createMountFuseFileSystem([{ path: "/", core: fs }]);
      try {
        const a = await resolveFusePath(mounted, "/file"), b = await resolveFusePath(mounted, "/other");
        try { assert.equal(await mounted.sameInode!(a.ino, b.ino), undefined); }
        finally { await a.forget(); await b.forget(); }
      } finally { await mounted.destroy(); }
    } finally { await file.forget(); await other.forget(); }
  } finally { await storage.destroy(); }
});
