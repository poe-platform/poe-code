import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { mkdirFusePath, removeFusePath, renameFusePath, setattrFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (value: string) => new TextEncoder().encode(value);

test("ordinary recursive removal uses a retained tree receipt through mounted quota and scope views", async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/tree/nested", { recursive: true });
  for (let i = 0; i < 140; i++) await writeFuseFile(memory, `/tree/nested/file ${i}`, bytes("data"));
  await writeFuseFile(memory, "/outside", bytes("keep"));
  await symlinkFusePath(memory, "/outside", "/tree/link");
  const removeTree = vi.spyOn(memory, "removeTree"), lookup = vi.spyOn(memory, "lookup");
  const readdir = vi.spyOn(memory, "readdir"), unlink = vi.spyOn(memory, "unlink");
  const mount = createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }]);
  const quota = createQuotaFuseFileSystem(mount, { maxOpenFiles: 8 });
  const scoped = scopeFuseFileSystem(quota, () => {}, new AbortController().signal);
  try {
    await removeFusePath(scoped, "/tree", { recursive: true });
    assert.equal(removeTree.mock.calls.length, 1);
    assert.equal(lookup.mock.calls.length, 1);
    assert.equal(readdir.mock.calls.length, 0);
    assert.equal(unlink.mock.calls.length, 0);
    assert.ok(removeTree.mock.calls[0]![2].expected);
    await assert.rejects(statFusePath(memory, "/tree"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(memory, "/outside"), bytes("keep"));
  } finally { await scoped.destroy(); await quota.destroy(); await mount.destroy(); await memory.destroy(); }
});

test("atomic permission refusal preserves ordinary partial recursive removal", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/tree");
    await writeFuseFile(fs, "/tree/removable", bytes("remove"));
    await mkdirFusePath(fs, "/tree/locked");
    await writeFuseFile(fs, "/tree/locked/keep", bytes("keep"));
    await setattrFusePath(fs, "/tree/locked", { mode: 0 });
    await assert.rejects(removeFusePath(fs, "/tree", { recursive: true }), { code: "EACCES" });
    await assert.rejects(statFusePath(fs, "/tree/removable"), { code: "ENOENT" });
    await setattrFusePath(fs, "/tree/locked", { mode: 0o700 });
    assert.deepEqual(await readFuseFile(fs, "/tree/locked/keep"), bytes("keep"));
  } finally { await fs.destroy(); }
});

test("recursive removal never falls back onto a replacement after a stale tree receipt", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/tree");
    await writeFuseFile(fs, "/tree/original", bytes("original"));
    const remove = fs.removeTree!.bind(fs);
    vi.spyOn(fs, "removeTree").mockImplementationOnce(async (...args) => {
      await renameFusePath(fs, "/tree", "/moved");
      await mkdirFusePath(fs, "/tree");
      await writeFuseFile(fs, "/tree/replacement", bytes("replacement"));
      return remove(...args);
    });
    await assert.rejects(removeFusePath(fs, "/tree", { recursive: true, force: true }), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(fs, "/tree/replacement"), bytes("replacement"));
    assert.deepEqual(await readFuseFile(fs, "/moved/original"), bytes("original"));
  } finally { await fs.destroy(); }
});

test("cancellation during bulk removal does not become a permission fallback", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new FsError("EACCES");
  try {
    await mkdirFusePath(fs, "/tree");
    await writeFuseFile(fs, "/tree/keep", bytes("keep"));
    vi.spyOn(fs, "removeTree").mockImplementationOnce(async () => { controller.abort(reason); throw reason; });
    await assert.rejects(removeFusePath(fs, "/tree", { recursive: true, signal: controller.signal }), error => error === reason);
    assert.deepEqual(await readFuseFile(fs, "/tree/keep"), bytes("keep"));
  } finally { await fs.destroy(); }
});

test("bulk removal retains its parent through a symlink swap", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/parent/tree", { recursive: true });
    await writeFuseFile(fs, "/parent/tree/file", bytes("remove"));
    await mkdirFusePath(fs, "/private/tree", { recursive: true });
    await writeFuseFile(fs, "/private/tree/file", bytes("keep"));
    const remove = fs.removeTree!.bind(fs);
    const bulk = vi.spyOn(fs, "removeTree").mockImplementationOnce(async (...args) => {
      await renameFusePath(fs, "/parent", "/held");
      await symlinkFusePath(fs, "/private", "/parent");
      return remove(...args);
    });
    await removeFusePath(fs, "/parent/tree", { recursive: true });
    assert.equal(bulk.mock.calls.length, 1);
    await assert.rejects(statFusePath(fs, "/held/tree"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/private/tree/file"), bytes("keep"));
  } finally { await fs.destroy(); }
});

for (const unavailable of ["capability", "revision", "method", "refusal"] as const) {
  test(`recursive removal still traverses when bulk deletion lacks ${unavailable}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, "/tree/nested", { recursive: true });
      await writeFuseFile(fs, "/tree/nested/file", bytes("data"));
      const lookup = fs.lookup.bind(fs);
      if (unavailable === "capability" || unavailable === "revision") {
        vi.spyOn(fs, "lookup").mockImplementation(async (...args) => {
          const entry = await lookup(...args), attr = { ...entry.attr };
          if (unavailable === "capability") attr.treeRemoval = false;
          else delete attr.revision;
          return { ...entry, attr };
        });
      }
      if (unavailable === "refusal") vi.spyOn(fs, "removeTree").mockRejectedValue(new FsError("ENOTSUP"));
      const readdir = vi.spyOn(fs, "readdir");
      const view = { ...fs };
      if (unavailable === "method") delete view.removeTree;
      await removeFusePath(view, "/tree", { recursive: true });
      assert.ok(readdir.mock.calls.length > 0);
      await assert.rejects(statFusePath(fs, "/tree"), { code: "ENOENT" });
    } finally { await fs.destroy(); }
  });
}

test("recursive removal does not bulk-delete across a nested mount", async () => {
  const root = createMemoryFuseFileSystem(), mounted = createMemoryFuseFileSystem();
  await mkdirFusePath(root, "/tree");
  await writeFuseFile(root, "/tree/removable", bytes("remove"));
  await writeFuseFile(mounted, "/keep", bytes("keep"));
  const bulk = vi.spyOn(root, "removeTree");
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/tree/mounted", core: mounted, readOnly: true },
  ]);
  try {
    await assert.rejects(removeFusePath(fs, "/tree", { recursive: true }));
    assert.equal(bulk.mock.calls.length, 0);
    assert.deepEqual(await readFuseFile(mounted, "/keep"), bytes("keep"));
  } finally { await fs.destroy(); await root.destroy(); await mounted.destroy(); }
});
