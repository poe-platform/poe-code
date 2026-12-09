import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { FsError } from "../src/contracts/errors.js";
import { readFuseFile, writeFuseFile, resolveFusePublicationTarget } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { toByteSource } from "../src/contracts/io.js";

for (const kind of ["mount", "device"] as const) for (const scoped of [false, true]) {
  for (const failed of [false, true]) test(`${kind} publication preserves ${failed ? "backend failure" : "completed acknowledgement"} after abort: scoped=${scoped}`, async () => {
    const memory = createMemoryFuseFileSystem(); await mkdirFusePath(memory, "/work");
    await writeFuseFile(memory, "/work/target", new Uint8Array([42]));
    const controller = new AbortController();
    const backing = { ...memory, publish: async (...args: Parameters<NonNullable<typeof memory.publish>>) => {
      const result = await memory.publish!(...args);
      controller.abort(false);
      if (failed) { await memory.forget(result.ino, 1); throw new FsError("EIO"); }
      return result;
    } };
    const adapter = kind === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]) : createDeviceFuseFileSystem(backing);
    const fs = scoped ? scopeFuseFileSystem(adapter, () => {}, controller.signal) : adapter;
    const target = await resolveFusePublicationTarget(fs, "/work/target");
    try {
      const publication = fs.publish!(target.parent, target.name, toByteSource(new Uint8Array([9])), {
        expected: target.entry?.attr.revision ?? null, ancestors: target.ancestors, signal: controller.signal,
      });
      if (failed) await assert.rejects(publication, { code: "EIO" });
      else { const result = await publication; await fs.forget(result.ino, 1); }
      assert.equal(controller.signal.aborted, true);
      assert.deepEqual(await readFuseFile(memory, "/work/target"), new Uint8Array([9]));
    } finally { await target.forget(); await fs.destroy(); if (scoped) await adapter.destroy(); await memory.destroy(); }
  });
}
