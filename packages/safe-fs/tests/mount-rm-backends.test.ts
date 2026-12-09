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
import { Shell } from "../../safe-bash/src/shell/shell.js";
import { filesystemCommands } from "../../safe-bash/src/commands/filesystem.js";
import { CommandRegistry } from "../../safe-bash/src/contracts/index.js";

const kinds = ["overlay", "quota", "unversioned", "external"] as const;
async function fixture(kind: typeof kinds[number]) {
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

for (const kind of kinds) for (const [command, path] of [["rm file", "/file"], ["rm -f file", "/file"], ["rm -r file", "/file"],
  ["rm -r folder", "/folder"], ["rm -rf folder", "/folder"], ["rm -ri folder", "/folder"], ["rm -d empty", "/empty"]] as const) {
  test(`ordinary ${command} works on mounted ${kind}`, async () => {
    const { backend, native, trashPut, close } = await fixture(kind);
    const shell = new Shell({ fs: native, cwd: "/outer/org", commands: new CommandRegistry(filesystemCommands()) });
    try {
      const result = await shell.exec(command, { stdin: "y\ny\ny\n" }); assert.equal(result.exitCode, 0, result.stderr);
      await assert.rejects(statFusePath(backend, path), { code: "ENOENT" });
      assert.deepEqual(await readFuseFile(backend, "/untouched"), Uint8Array.of(1));
      assert.equal(trashPut.mock.calls.length, 0);
    } finally { await shell.dispose(); await close(); }
  });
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

test("recursive removal of a file works without atomic tree removal", async () => {
  const memory = createMemoryFuseFileSystem(); await writeFuseFile(memory, "/file", Uint8Array.of(1)); delete memory.removeTree;
  const shell = new Shell({ fs: memory, commands: new CommandRegistry(filesystemCommands()) });
  try {
    const result = await shell.exec("rm -r /file"); assert.equal(result.exitCode, 0, result.stderr);
    await assert.rejects(statFusePath(memory, "/file"), { code: "ENOENT" });
  } finally { await shell.dispose(); await memory.destroy(); }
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
