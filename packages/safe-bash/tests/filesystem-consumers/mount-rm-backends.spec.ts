import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createMountFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { createOverlayFuseFileSystem } from "@poe-code/safe-fs/fs/overlay";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { readFuseFile, writeFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { Shell } from "../../src/shell/shell.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { CommandRegistry } from "../../src/contracts/index.js";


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


test("recursive removal of a file works without atomic tree removal", async () => {
  const memory = createMemoryFuseFileSystem(); await writeFuseFile(memory, "/file", Uint8Array.of(1)); delete memory.removeTree;
  const shell = new Shell({ fs: memory, commands: new CommandRegistry(filesystemCommands()) });
  try {
    const result = await shell.exec("rm -r /file"); assert.equal(result.exitCode, 0, result.stderr);
    await assert.rejects(statFusePath(memory, "/file"), { code: "ENOENT" });
  } finally { await shell.dispose(); await memory.destroy(); }
});
