import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { fuseCommitGuard } from "../src/fs/fuse-atomic.js";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createMountFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { createOverlayFuseFileSystem } from "@poe-code/safe-fs/fs/overlay";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { readFuseFile, writeFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { mkdirFusePath, removeFusePath, resolveFuseParent, renameFusePath } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";


async function fixture(kind: "overlay" | "quota" | "unversioned" | "external") {
  const base = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem(), root = createMemoryFuseFileSystem();
  await mkdirFusePath(base, "/folder"); await mkdirFusePath(base, "/empty"); await mkdirFusePath(root, "/outer");
  for (const path of ["/folder/file", "/file", "/untouched"]) await writeFuseFile(base, path, Uint8Array.of(1));
  let backend: FuseFileSystem = base;
  if (kind === "overlay") backend = createOverlayFuseFileSystem({ lower: base, upper });
  if (kind === "quota") backend = createQuotaFuseFileSystem(base, { maxBytes: 1024 });
  if (kind === "external") backend = { ...base };
  if (kind === "unversioned") backend = { ...base,
    async lookup(...args) { const entry = await base.lookup(...args), attr = { ...entry.attr }; delete attr.revision; return { ...entry, attr }; },
    async getattr(...args) { const attr = { ...await base.getattr(...args) }; delete attr.revision; return attr; },
  };
  const native = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/outer/org", core: backend, readOnly: false }]);
  const trashPut = vi.fn<NonNullable<FuseFileSystem["trashPut"]>>().mockRejectedValue(new Error("ordinary rm invoked trash"));
  native.trashPut = trashPut;
  return { backend, native, trashPut, async close() { await native.destroy(); await backend.destroy(); if (backend !== base) await base.destroy(); await upper.destroy(); await root.destroy(); } };
}


for (const kind of ["external", "unversioned"] as const) test(`cross-backend ancestor comparison refuses unqualified ${kind} without mutation`, async () => {
  const { backend, native, close } = await fixture(kind);
  const parent = await resolveFuseParent(native, "/outer/org/file");
  try {
    await assert.rejects(removeFusePath(native, "/outer/org/file", { ancestors: parent.ancestors }), { code: "ENOTSUP" });
    assert.deepEqual(await readFuseFile(backend, "/file"), Uint8Array.of(1));
  } finally { await parent.forget(); await close(); }
});


for (const kind of ["overlay", "quota"] as const) for (const recursive of [false, true]) test(`mounted ${kind} rejects stale removal revision, recursive=${recursive}`, async () => {
  const { backend, native, close } = await fixture(kind);
  const path = recursive ? "/folder" : "/file";
  try {
    const expected = (await statFusePath(native, "/outer/org/untouched")).revision!;
    await assert.rejects(removeFusePath(native, `/outer/org${path}`, { expected, recursive }), { code: kind === "overlay" && recursive ? "ENOTSUP" : "EAGAIN" });
    assert.deepEqual(await readFuseFile(backend, recursive ? "/folder/file" : "/file"), Uint8Array.of(1));
  } finally { await close(); }
});


for (const kind of ["overlay", "quota"] as const) for (const mounted of [false, true]) for (const condition of ["guard", "ancestors"] as const) {
  test(`${kind} refuses stale ${condition}-only removal, mounted=${mounted}`, async () => {
    const { backend, native, close } = await fixture(kind);
    const fs = mounted ? native : backend, path = `${mounted ? "/outer/org" : ""}/folder/file`;
    const parent = await resolveFuseParent(fs, path);
    try {
      // Exercise upper entries as well as quota-backed ones.
      await writeFuseFile(backend, "/folder/file", Uint8Array.of(2));
      if (condition === "ancestors") {
        await renameFusePath(backend, "/folder", "/old"); await mkdirFusePath(backend, "/folder");
      }
      const options = condition === "guard" ? { [fuseCommitGuard]: () => { throw new FsError("EAGAIN"); } } : { ancestors: parent.ancestors };
      await assert.rejects(fs.unlink!(parent.ino, parent.name, options), { code: mounted && condition === "ancestors" ? "ENOTSUP" : "EAGAIN" });
      assert.deepEqual(await readFuseFile(backend, `${condition === "ancestors" ? "/old" : "/folder"}/file`), Uint8Array.of(2));
    } finally { await parent.forget(); await close(); }
  });
}
