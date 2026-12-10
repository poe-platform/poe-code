import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { mkdirFusePath, removeFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseDirectory, resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (name: string) => new TextEncoder().encode(name);

test("prospective link checks validate both parents and names without creating either entry", async () => {
  const fs = createMemoryFuseFileSystem(), foreign = createMemoryFuseFileSystem();
  try {
    await fs.checkLink!(fs.root, bytes("from"), fs.root, bytes("to"));
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
    await assert.rejects(fs.checkLink!(foreign.root, bytes("a"), fs.root, bytes("b")), {code: "EBADF"});
    await assert.rejects(fs.checkLink!(fs.root, bytes("a"), foreign.root, bytes("b")), {code: "EBADF"});
    await assert.rejects(fs.checkLink!(fs.root, bytes(".."), fs.root, bytes("b")), {code: "EINVAL"});
    await assert.rejects(fs.checkLink!(fs.root, bytes("a"), fs.root, bytes("b/c")), {code: "EINVAL"});
    const reason = new Error("cancelled");
    await assert.rejects(fs.checkLink!(fs.root, bytes("a"), fs.root, bytes("b"), {signal: AbortSignal.abort(reason)}), error => error === reason);
    await writeFuseFile(fs, "/file", bytes("data"));
    const file = await resolveFusePath(fs, "/file");
    try {
      await assert.rejects(fs.checkLink!(file.ino, bytes("a"), fs.root, bytes("b")), {code: "ENOTDIR"});
      await assert.rejects(fs.checkLink!(fs.root, bytes("a"), file.ino, bytes("b")), {code: "ENOTDIR"});
    } finally { await file.forget(); }
  } finally { await fs.destroy(); await foreign.destroy(); }
});

test("mount and device link checks reject protected entries and cross-provider routes", async () => {
  const root = createMemoryFuseFileSystem(), other = createMemoryFuseFileSystem();
  const mount = createMountFuseFileSystem([{path: "/", core: root, readOnly: false}, {path: "/mnt/nested", core: other, readOnly: false}]);
  const fs = createDeviceFuseFileSystem(mount);
  try {
    const nested = await resolveFusePath(fs, "/mnt/nested");
    try {
      await fs.checkLink!(nested.ino, bytes("one"), nested.ino, bytes("two"));
      await assert.rejects(fs.checkLink!(fs.root, bytes("a"), nested.ino, bytes("b")), {code: "EXDEV"});
      for (const name of ["dev", "mnt"]) {
        await assert.rejects(fs.checkLink!(fs.root, bytes(name), fs.root, bytes("b")), {code: "EBUSY"});
        await assert.rejects(fs.checkLink!(fs.root, bytes("a"), fs.root, bytes(name)), {code: "EBUSY"});
      }
    } finally { await nested.forget(); }
  } finally { await fs.destroy(); await mount.destroy(); await root.destroy(); await other.destroy(); }
});

test("overlay link checks do not copy up lower-only entries or directories", async () => {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({upper, lower});
  try {
    await mkdirFusePath(lower, "/dst"); await writeFuseFile(lower, "/low", bytes("original"));
    const dst = await resolveFusePath(fs, "/dst");
    try {
      await assert.rejects(fs.checkLink!(dst.ino, bytes("planned"), dst.ino, bytes("alias")), {code: "ENOTSUP"});
      await assert.rejects(fs.checkLink!(fs.root, bytes("low"), fs.root, bytes("alias")), {code: "ENOTSUP"});
      await fs.checkLink!(fs.root, bytes("new"), fs.root, bytes("alias"));
      assert.deepEqual(await readFuseDirectory(upper, "/"), []);
      await removeFusePath(fs, "/low");
      await fs.checkLink!(fs.root, bytes("low"), fs.root, bytes("alias"));
      assert.deepEqual(await readFuseDirectory(upper, "/"), []);
    } finally { await dst.forget(); }
  } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); }
});

test("link checks honor readonly and scoped writable-root policy through quota", async () => {
  const core = createMemoryFuseFileSystem(), quota = createQuotaFuseFileSystem(core, {});
  const ro = createReadOnlyFuseFileSystem(core);
  try {
    await assert.rejects(ro.checkLink!(ro.root, bytes("a"), ro.root, bytes("b")), {code: "EROFS"});
    await mkdirFusePath(quota, "/allowed");
    const inside = await resolveFusePath(quota, "/allowed");
    const fs = scopeFuseFileSystem(quota, () => {}, new AbortController().signal, {writableRoots: [inside]});
    try {
      await fs.checkLink!(inside.ino, bytes("a"), inside.ino, bytes("b"));
      await assert.rejects(fs.checkLink!(inside.ino, bytes("a"), fs.root, bytes("b")), {code: "EACCES"});
    } finally { await fs.destroy(); await inside.forget(); }
  } finally { await ro.destroy(); await quota.destroy(); await core.destroy(); }
});
