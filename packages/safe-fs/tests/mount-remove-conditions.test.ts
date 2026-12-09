import assert from "node:assert/strict";
import { test } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { readFuseFile, writeFuseFile, statFusePath, resolveFusePath } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, renameFusePath, removeFusePath, resolveFuseParent } from "../src/fs/fuse-path-mutations.js";
import { fuseCommitGuard } from "../src/fs/fuse-atomic.js";

for (const race of ["none", "local ancestor", "outer ancestor", "entry"] as const) {
  test(`mounted conditional rm preserves identities: ${race}`, async () => {
    const root = createMemoryFuseFileSystem(), writable = createMemoryFuseFileSystem();
    await mkdirFusePath(root, "/outer"); await mkdirFusePath(writable, "/parent");
    await writeFuseFile(writable, "/parent/file", Uint8Array.of(1));
    let calls = 0;
    const unlink = writable.unlink!.bind(writable);
    writable.unlink = async (...args) => {
      calls++;
      if (race === "local ancestor") {
        await renameFusePath(writable, "/parent", "/old"); await mkdirFusePath(writable, "/parent"); await writeFuseFile(writable, "/parent/file", Uint8Array.of(2));
      }
      if (race === "outer ancestor") { await renameFusePath(root, "/outer", "/old-outer"); await mkdirFusePath(root, "/outer"); }
      if (race === "entry") { await unlink(args[0], args[1]); await writeFuseFile(writable, "/parent/file", Uint8Array.of(2)); }
      return unlink(...args);
    };
    const mounted = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/outer/org", core: writable, readOnly: false }]);
    const path = "/outer/org/parent/file", target = await resolveFuseParent(mounted, path);
    const expected = (await statFusePath(mounted, path)).revision!;
    try {
      const removed = mounted.unlink!(target.ino, target.name, { expected, ancestors: target.ancestors });
      if (race === "none") { await removed; await assert.rejects(statFusePath(writable, "/parent/file"), { code: "ENOENT" }); }
      else {
        await assert.rejects(removed, { code: "EAGAIN" });
        assert.deepEqual(await readFuseFile(writable, race === "local ancestor" ? "/old/file" : "/parent/file"), Uint8Array.of(race === "entry" ? 2 : 1));
        if (race === "local ancestor") assert.deepEqual(await readFuseFile(writable, "/parent/file"), Uint8Array.of(2));
      }
      assert.equal(calls, 1);
    } finally { await target.forget(); await mounted.destroy(); await root.destroy(); await writable.destroy(); }
  });
}

for (const mounted of [false, true]) for (const condition of ["guard", "expected", "ancestors"] as const) for (const stale of [false, true]) {
  test(`native rm enforces ${condition} alone, mounted=${mounted}, stale=${stale}`, async () => {
    const backend = createMemoryFuseFileSystem(); await mkdirFusePath(backend, "/parent");
    await writeFuseFile(backend, "/parent/file", Uint8Array.of(1));
    const fs = mounted ? createMountFuseFileSystem([{ path: "/", core: backend, readOnly: false }]) : backend;
    const target = await resolveFuseParent(fs, "/parent/file");
    const expected = (await statFusePath(fs, "/parent/file")).revision!;
    let calls = 0;
    const options = {
      ...(condition === "guard" ? { [fuseCommitGuard]: () => { calls++; if (stale) throw new FsError("EAGAIN"); } } : {}),
      ...(condition === "expected" ? { expected } : {}),
      ...(condition === "ancestors" ? { ancestors: target.ancestors } : {}),
    };
    try {
      if (stale && condition === "expected") { await removeFusePath(backend, "/parent/file"); await writeFuseFile(backend, "/parent/file", Uint8Array.of(1)); }
      if (stale && condition === "ancestors") {
        await renameFusePath(backend, "/parent", "/old"); await mkdirFusePath(backend, "/parent"); await writeFuseFile(backend, "/parent/file", Uint8Array.of(1));
      }
      const removed = fs.unlink!(target.ino, target.name, options);
      if (stale) { await assert.rejects(removed, { code: "EAGAIN" }); assert.deepEqual(await readFuseFile(backend, "/parent/file"), Uint8Array.of(1)); }
      else { await removed; await assert.rejects(statFusePath(backend, "/parent/file"), { code: "ENOENT" }); }
      assert.equal(calls, condition === "guard" ? 1 : 0);
    } finally { await target.forget(); await fs.destroy(); if (mounted) await backend.destroy(); }
  });
}

for (const recursive of [false, true]) test(`missing native removal rejects before mutation, recursive=${recursive}`, async () => {
  const backend = createMemoryFuseFileSystem(); await mkdirFusePath(backend, "/folder"); await writeFuseFile(backend, "/folder/file", Uint8Array.of(1));
  const root = { ...backend };
  if (recursive) delete root.removeTree; else delete root.unlink;
  const fs = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }]);
  const path = recursive ? "/folder" : "/folder/file";
  try {
    await assert.rejects(removeFusePath(fs, path, { recursive, expected: (await statFusePath(fs, path)).revision! }), { code: "ENOTSUP" });
    assert.deepEqual(await readFuseFile(backend, "/folder/file"), Uint8Array.of(1));
  } finally { await fs.destroy(); await backend.destroy(); }
});

test("retained parent removal cannot be redirected by parent replacement", async () => {
  const backend = createMemoryFuseFileSystem(); await mkdirFusePath(backend, "/parent"); await writeFuseFile(backend, "/parent/file", Uint8Array.of(1));
  const fs = createMountFuseFileSystem([{ path: "/", core: backend, readOnly: false }]);
  const parent = await resolveFusePath(fs, "/parent");
  try {
    await renameFusePath(backend, "/parent", "/old"); await mkdirFusePath(backend, "/parent"); await writeFuseFile(backend, "/parent/file", Uint8Array.of(2));
    await fs.unlink!(parent.ino, new TextEncoder().encode("file"));
    assert.deepEqual(await readFuseFile(backend, "/parent/file"), Uint8Array.of(2));
    await assert.rejects(statFusePath(backend, "/old/file"), { code: "ENOENT" });
  } finally { await parent.forget(); await fs.destroy(); await backend.destroy(); }
});
