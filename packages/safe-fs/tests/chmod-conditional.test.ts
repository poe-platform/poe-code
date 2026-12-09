import assert from "node:assert/strict";
import { onTestFinished, test } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import type { FuseMutationOptions } from "../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { fuseCommitGuard, fuseAtomicInspections } from "../src/fs/fuse-atomic.js";
import { mkdirFusePath, renameFusePath } from "../src/fs/fuse-path-mutations.js";
import { resolveFusePath, readFuseFile, writeFuseFile, statFusePath } from "../src/fs/fuse-runtime.js";

async function fixture(kind: "memory" | "mount" | "overlay") {
  const backing = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem(), root = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work/sub", { recursive: true });
  await writeFuseFile(backing, "/work/sub/file", Uint8Array.of(17), { mode: 0o640 });
  const lower = createReadOnlyFuseFileSystem(backing);
  const fs = kind === "mount" ? createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/mounted", core: backing, readOnly: false }])
    : kind === "overlay" ? createOverlayFuseFileSystem({ lower, upper }) : backing;
  const path = `${kind === "mount" ? "/mounted" : ""}/work/sub/file`;
  const entry = await resolveFusePath(fs, path);
  const options = { expected: entry.attr.revision!, ancestors: entry.ancestors };
  onTestFinished(async () => { await entry.forget(); if (fs !== backing) await fs.destroy(); await lower.destroy(); await backing.destroy(); await upper.destroy(); await root.destroy(); });
  return { backing, upper, fs, path, entry, options };
}

for (const kind of ["memory", "mount", "overlay"] as const) {
  test(`${kind} conditional chmod validates ancestry and changes only the selected mode`, async () => {
    const { backing, fs, path, entry, options } = await fixture(kind);
    let guards = 0;
    await fs.setattr!(entry.ino, { mode: 0o600 }, undefined, { ...options, [fuseCommitGuard]() { guards++; } } as typeof options);
    assert.ok(guards > 0);
    assert.equal((await statFusePath(fs, path)).mode! & 0o777, 0o600);
    assert.deepEqual(await readFuseFile(fs, path), Uint8Array.of(17));
    if (kind === "overlay") assert.equal((await statFusePath(backing, "/work/sub/file")).mode! & 0o777, 0o640);
  });

  for (const replacement of ["parent", "target"] as const) test(`${kind} conditional chmod refuses a replaced ${replacement} without changing either target`, async () => {
    const { backing, fs, path, entry, options } = await fixture(kind);
    const moved = replacement === "parent" ? "/work/sub" : "/work/sub/file";
    await renameFusePath(backing, moved, "/saved");
    if (replacement === "parent") await mkdirFusePath(backing, "/work/sub");
    await writeFuseFile(backing, "/work/sub/file", Uint8Array.of(29), { mode: 0o644 });
    await assert.rejects(fs.setattr!(entry.ino, { mode: 0o777 }, undefined, options), { code: "EAGAIN" });
    const oldPath = replacement === "parent" ? "/saved/file" : "/saved";
    assert.equal((await statFusePath(backing, oldPath)).mode! & 0o777, 0o640);
    assert.equal((await statFusePath(backing, "/work/sub/file")).mode! & 0o777, 0o644);
    assert.deepEqual(await readFuseFile(fs, path), Uint8Array.of(29));
  });

  test(`${kind} conditional chmod propagates a refused commit guard before changing metadata`, async () => {
    const { backing, fs, path, entry, options } = await fixture(kind);
    const reason = new FsError("EAGAIN", { message: "conditional chmod guard refused" });
    await assert.rejects(fs.setattr!(entry.ino, { mode: 0o777 }, undefined, { ...options, [fuseCommitGuard]() { throw reason; } } as typeof options), error => error === reason);
    assert.equal((await statFusePath(fs, path)).mode! & 0o777, 0o640);
    assert.equal((await statFusePath(backing, "/work/sub/file")).mode! & 0o777, 0o640);
  });

  test(`${kind} scoped chmod forwards receipts and commit guards`, async () => {
    const { fs, path } = await fixture(kind);
    const scoped = scopeFuseFileSystem(fs, () => {}, new AbortController().signal);
    const entry = await resolveFusePath(scoped, path);
    try {
      const options = { expected: entry.attr.revision!, ancestors: entry.ancestors };
      await assert.rejects(scoped.setattr!(entry.ino, { mode: 0o777 }, undefined, { ...options, [fuseCommitGuard]() { throw new FsError("EAGAIN"); } } as typeof options), { code: "EAGAIN" });
      assert.equal((await statFusePath(fs, path)).mode! & 0o777, 0o640);
      await scoped.setattr!(entry.ino, { mode: 0o600 }, undefined, options);
      assert.equal((await statFusePath(fs, path)).mode! & 0o777, 0o600);
    } finally { await entry.forget(); await scoped.destroy(); }
  });

  test(`${kind} conditional chmod rejects malformed ancestry before mutation`, async () => {
    const { fs, path, entry, options } = await fixture(kind);
    await assert.rejects(fs.setattr!(entry.ino, { mode: 0o777 }, undefined, { ...options, ancestors: false as unknown as NonNullable<FuseMutationOptions["ancestors"]> }), { code: "EINVAL" });
    assert.equal((await statFusePath(fs, path)).mode! & 0o777, 0o640);
  });

  test(`${kind} conditional chmod preserves captured cancellation when its guard replaces caller options`, async () => {
    const { fs, path, entry, options } = await fixture(kind);
    const controller = new AbortController();
    const mutation = { ...options, signal: controller.signal, [fuseCommitGuard]() { controller.abort(false); mutation.signal = new AbortController().signal; } };
    await assert.rejects(fs.setattr!(entry.ino, { mode: 0o777 }, undefined, mutation), error => error === false);
    assert.equal((await statFusePath(fs, path)).mode! & 0o777, 0o640);
  });
}

test("overlay refuses guarded copy-up when lower atomic inspection is unavailable", async () => {
  const backing = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", Uint8Array.of(17), { mode: 0o640 });
  const lower = createReadOnlyFuseFileSystem(backing);
  fuseAtomicInspections.delete(lower);
  const fs = createOverlayFuseFileSystem({ lower, upper });
  const entry = await resolveFusePath(fs, "/file");
  try {
    await assert.rejects(fs.setattr!(entry.ino, { mode: 0o777 }, undefined, { expected: entry.attr.revision!, ancestors: entry.ancestors }), { code: "ENOTSUP" });
    assert.equal((await statFusePath(backing, "/file")).mode! & 0o777, 0o640);
    await assert.rejects(lower.setattr!(backing.root, { mode: 0o777 }), { code: "EROFS" });
  } finally { await entry.forget(); await fs.destroy(); await lower.destroy(); await backing.destroy(); await upper.destroy(); }
});

test("conditional chmod preserves the protected mount-root refusal", async () => {
  const backing = createMemoryFuseFileSystem(), root = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/mounted", core: backing, readOnly: false }]);
  const entry = await resolveFusePath(fs, "/mounted");
  try {
    await assert.rejects(fs.setattr!(entry.ino, { mode: 0o700 }, undefined, { expected: entry.attr.revision!, ancestors: entry.ancestors }), { code: "EBUSY" });
    assert.equal((await backing.getattr(backing.root)).mode! & 0o777, entry.attr.mode! & 0o777);
  } finally { await entry.forget(); await fs.destroy(); await backing.destroy(); await root.destroy(); }
});

test("read-only upper stores do not gain conditional mutation capabilities", async () => {
  const backing = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const upper = createReadOnlyFuseFileSystem(backing);
  const fs = createOverlayFuseFileSystem({ upper, lower });
  try {
    assert.equal((await fs.getattr(fs.root)).atomicPublication, false);
    await assert.rejects(fs.setattr!(fs.root, { mode: 0o777 }), { code: "EROFS" });
  } finally { await fs.destroy(); await upper.destroy(); await backing.destroy(); await lower.destroy(); }
});
