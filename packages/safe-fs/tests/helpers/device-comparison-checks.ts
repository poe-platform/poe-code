import { compareFuseInodes, createDeviceFuseFileSystem, createMemoryFuseFileSystem, resolveFusePath, symlinkFusePath, writeFuseFile } from "../../src/core.js";
import type { FuseFileSystem } from "../../src/contracts/fuse.js";

export async function deviceComparisonChecks() {
  const memory = createMemoryFuseFileSystem();
  await symlinkFusePath(memory, "/dev", "/devices");
  await symlinkFusePath(memory, "/dev/null", "/null-alias");
  // A copied surface has no registered identity authority, even with honest metadata.
  const backing: FuseFileSystem = { ...memory };
  delete backing.sameInode;
  const devices = createDeviceFuseFileSystem(backing);
  const identified = createDeviceFuseFileSystem(memory);
  const results: (boolean | undefined)[] = [];
  const pairs: [FuseFileSystem, string, FuseFileSystem, string][] = [
    [devices, "/dev", devices, "/"],
    [devices, "/", devices, "/dev"],
    [devices, "/dev/null", devices, "/"],
    [devices, "/", devices, "/dev/null"],
    [devices, "/devices", devices, "/dev"],
    [devices, "/null-alias", devices, "/dev/null"],
    [devices, "/dev", devices, "/dev/null"],
    [devices, "/null-alias", devices, "/dev/null"],
    [identified, "/ordinary", identified, "/other"],
    [identified, "/ordinary", memory, "/ordinary"],
    [devices, "/devices", devices, "/dev"],
  ];
  try {
    await writeFuseFile(memory, "/ordinary", new Uint8Array([1]));
    await writeFuseFile(memory, "/other", new Uint8Array([2]));
    for (const [left, path, right, other] of pairs) {
      const a = await resolveFusePath(left, path);
      try {
        const b = await resolveFusePath(right, other);
        try { results.push(await compareFuseInodes(left, a.ino, right, b.ino, {})); }
        finally { await b.forget(); }
      } finally { await a.forget(); }
    }
    const controller = new AbortController();
    const reason = new Error("cancel comparison");
    controller.abort(reason);
    try {
      await compareFuseInodes(devices, devices.root, devices, devices.root, { signal: controller.signal });
      throw new Error("comparison ignored cancellation");
    } catch (error) {
      if (error !== reason) throw error;
    }
    return results;
  } finally { await identified.destroy(); await devices.destroy(); await memory.destroy(); }
}
