import assert from "node:assert/strict";
import { test } from "node:test";
import type { FuseFileSystem, FuseStat } from "../../safe-fs/src/contracts/fuse.js";
import { toByteSource } from "../../safe-fs/src/contracts/io.js";
import { createDeviceFuseFileSystem } from "../../safe-fs/src/fs/devices/fuse.js";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../../safe-fs/src/fs/overlay/index.js";
import { createMountFuseFileSystem } from "../../safe-fs/src/fs/mount/index.js";
import { resolveFusePath, openFuseFile, readFuseFile, writeFuseFile } from "../../safe-fs/src/fs/fuse-runtime.js";
import { mkdirFusePath, linkFusePath } from "../../safe-fs/src/fs/fuse-path-mutations.js";
const bytes = (s: string) => new TextEncoder().encode(s);
const admission = (stat: FuseStat) => [stat.conditionalRemoval, stat.treeRemoval, stat.treeCleanup,
  stat.anonymousFiles, stat.atomicPublication, stat.preserveIdentityPublication, stat.permissions].map(value => value === true);
async function stat(fs: FuseFileSystem, path: string) {
  const entry = await resolveFusePath(fs, path);
  try {
    const observed = await fs.getattr(entry.ino);
    assert.deepEqual(admission(entry.attr), admission(observed));
    return observed;
  } finally { await entry.forget(); }
}

test("memory admission distinguishes directories and files", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    assert.deepEqual(admission(await stat(fs, "/")), Array(7).fill(true));
    await writeFuseFile(fs, "/file", bytes("data"));
    assert.deepEqual(admission(await stat(fs, "/file")), [false, false, false, false, false, true, true]);
    const dir = await fs.mkdir!(fs.root, bytes("dir"), 0o755);
    assert.deepEqual(admission(dir.attr), Array(7).fill(true));
    await fs.forget(dir.ino, 1);
  } finally { await fs.destroy(); }
});

test("mount admission masks read-only and synthetic ancestry", async () => {
  const root = createMemoryFuseFileSystem(), child = createMemoryFuseFileSystem();
  await mkdirFusePath(child, "/dir"); await writeFuseFile(child, "/file", bytes("data"));
  const fs = createMountFuseFileSystem([
    {path:"/", core:root}, {path:"/direct", core:child},
    {path:"/synthetic/deep", core:child}, {path:"/readonly", core:child, readOnly:true},
  ]);
  try {
    assert.deepEqual(admission(await stat(fs, "/direct")), [true, false, true, true, true, true, true]);
    assert.deepEqual(admission(await stat(fs, "/direct/dir")), Array(7).fill(true));
    assert.deepEqual(admission(await stat(fs, "/synthetic")), Array(7).fill(false));
    assert.deepEqual(admission(await stat(fs, "/synthetic/deep/dir")), [false, true, true, true, true, true, true]);
    for (const path of ["/readonly/dir", "/readonly/file"])
      assert.deepEqual(admission(await stat(fs, path)), [false, false, false, false, false, false, true]);
  } finally { await fs.destroy(); await child.destroy(); await root.destroy(); }
});

test("overlay admission tracks lower handles and hardlinks", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("data")); await writeFuseFile(lower, "/shared", bytes("data"));
  await linkFusePath(lower, "/shared", "/alias");
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    assert.deepEqual(admission(await stat(fs, "/")), [true, false, true, true, true, true, true]);
    assert.equal((await stat(fs, "/file")).preserveIdentityPublication, true);
    assert.equal((await stat(fs, "/shared")).preserveIdentityPublication, false);
    const file = await openFuseFile(fs, "/file", {flag:"r"});
    assert.equal((await fs.getattr(file.ino, file.fh)).preserveIdentityPublication, false);
    assert.equal((await stat(fs, "/file")).preserveIdentityPublication, false);
    await file.release();
    assert.equal((await stat(fs, "/file")).preserveIdentityPublication, true);
  } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); }
});

test("overlay does not claim cross-storage guards for an uninspectable mount layer", async () => {
  const memory = createMemoryFuseFileSystem(); await mkdirFusePath(memory, "/dir");
  const lower = createMountFuseFileSystem([{path:"/", core:new Proxy(memory, {})}]), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    for (const path of ["/", "/dir"])
      assert.deepEqual(admission(await stat(fs, path)), [false, false, true, true, false, true, true]);
  } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); await memory.destroy(); }
});


test("overlay enforces cross-storage guards through an inspectable mount layer", async () => {
  const memory = createMemoryFuseFileSystem(); await mkdirFusePath(memory, "/dir");
  await writeFuseFile(memory, "/dir/file", bytes("original"));
  await writeFuseFile(memory, "/dir/removable", bytes("lower-only"));
  const lower = createMountFuseFileSystem([{path:"/", core:memory}]), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    for (const path of ["/", "/dir"])
      assert.deepEqual(admission(await stat(fs, path)), [true, false, true, true, true, true, true]);
    const parent = await resolveFusePath(fs, "/dir"), entry = await resolveFusePath(fs, "/dir/file");
    try {
      const expected = entry.attr.revision;
      assert.ok(expected);
      await assert.doesNotReject(() => fs.getattr(entry.ino, undefined, {expected}));
      const source = (async function* () {
        yield bytes("replacement");
        await writeFuseFile(memory, "/dir/file", bytes("raced"));
      })();
      await assert.rejects(fs.publish!(parent.ino, bytes("file"), source, {
        expected, ancestors: entry.ancestors,
      }), {code:"EAGAIN"});
      await assert.rejects(fs.unlink!(parent.ino, bytes("file"), {
        expected, ancestors: entry.ancestors,
      }), {code:"EAGAIN"});
      await assert.rejects(fs.getattr(entry.ino, undefined, {expected}), {code:"EAGAIN"});
      assert.deepEqual(await readFuseFile(fs, "/dir/file"), bytes("raced"));
      await assert.rejects(stat(upper, "/dir/file"), {code:"ENOENT"});
      const current = await fs.getattr(entry.ino);
      assert.ok(current.revision);
      const committed = await fs.publish!(parent.ino, bytes("file"), toByteSource(bytes("committed")), {
        expected: current.revision, ancestors: entry.ancestors,
      });
      await fs.forget(committed.ino, 1);
      assert.deepEqual(await readFuseFile(fs, "/dir/file"), bytes("committed"));
      assert.deepEqual(await readFuseFile(memory, "/dir/file"), bytes("raced"));
      const removable = await resolveFusePath(fs, "/dir/removable");
      try {
        assert.ok(removable.attr.revision);
        await fs.unlink!(parent.ino, bytes("removable"), {
          expected: removable.attr.revision, ancestors: removable.ancestors,
        });
      } finally { await removable.forget(); }
      await assert.rejects(stat(fs, "/dir/removable"), {code:"ENOENT"});
      assert.deepEqual(await readFuseFile(memory, "/dir/removable"), bytes("lower-only"));
    } finally { await entry.forget(); await parent.forget(); }
  } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); await memory.destroy(); }
});


test("synthetic devices do not advertise memory namespace mutations", async () => {
  const memory = createMemoryFuseFileSystem(), fs = createDeviceFuseFileSystem(memory);
  try {
    for (const path of ["/dev", "/dev/null", "/dev/zero", "/dev/random"])
      assert.deepEqual(admission(await stat(fs, path)), Array(7).fill(false));
  } finally { await fs.destroy(); await memory.destroy(); }
});
