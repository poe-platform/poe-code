import { createMemoryFileSystem } from "../src/fs/memory/index.js";
import { createMountFileSystem } from "../src/fs/mount/index.js";
import { expect, it } from "vitest";
import type { CommandContext } from "safe-bash-contracts";
import { resolveFusePath } from "../src/fs/fuse-runtime.js";
import { resolveFuseParent } from "../src/fs/fuse-path-mutations.js";
import { stageMoveReplacement } from "../../safe-bash/src/commands/move-staging.js";

for (const failure of ["none", "read", "write", "publish", "abort"]) it(`native move publication preserves bounded I/O and cleanup: ${failure}`, async () => {
  const controller = new AbortController();
  const fault = new Error(failure);
  const size = 1024 * 1024;
  const memory = createMemoryFileSystem();
  await memory.writeFile("/source", new Uint8Array(size).fill(9));
  const fs = memory.fuse!;
  const entry = await resolveFusePath(fs, "/source");
  const sourceParent = await resolveFuseParent(fs, "/source");
  const parent = await resolveFuseParent(fs, "/target");
  let read = 0, written = 0, closes = 0, published = false;
  const readNative = fs.read, release = fs.release, publish = fs.publish!;
  fs.read = async (ino, fh, position, maximum, options) => {
    if (failure === "read") throw fault;
    expect(read - written).toBeLessThanOrEqual(65536);
    expect(position).toBe(BigInt(read));
    expect(maximum).toBeLessThanOrEqual(65536);
    const bytes = await readNative(ino, fh, position, maximum, options);
    read += bytes.length;
    return bytes;
  };
  fs.release = async (...args) => { closes++; await release(...args); };
  fs.publish = async (ino, name, source, options) => {
    const admitted = (async function* () {
      for await (const bytes of source) {
        if (failure === "write") throw fault;
        if (failure === "abort") controller.abort(fault);
        controller.signal.throwIfAborted();
        expect(bytes[0]).toBe(9);
        written += bytes.length;
        yield bytes;
      }
      if (failure === "publish") throw fault;
    })();
    const result = await publish(ino, name, admitted, options);
    published = true;
    return result;
  };
  const context = { signal: controller.signal, fs } as CommandContext;
  try {
    const work = stageMoveReplacement(context, "/source", "/target", entry,
      { parent, destination: undefined, sourceParent }, { async step() {} } as never);
    if (failure === "none") await work; else await expect(work).rejects.toBe(fault);
    expect(published).toBe(failure === "none");
    expect(closes).toBe(1);
    expect((await memory.readdir("/")).map(entry => entry.name).sort()).toEqual(failure === "none" ? ["source", "target"] : ["source"]);
  } finally { await entry.forget(); await parent.forget(); await sourceParent.forget(); await fs.destroy(); }
});

it("mounted retained staging writers seal receipts that publish through the same mount", async () => {
  const backend = createMemoryFileSystem();
  const fs = createMountFileSystem({ root: createMemoryFileSystem(), mounts: { "/data": backend } });
  const parent = await fs.stat("/data");
  expect((await fs.capabilitiesFor("/data", { stagingAncestry: true })).retainedStagingWrite).toBe(true);
  const staging = await fs.createStagedFile("/data/.stage", "file", { type: "file", data: new Uint8Array() }, { parent, retainCleanup: true });
  try {
    await staging.writer!.write(Uint8Array.of(1, 2));
    await staging.writer!.write(Uint8Array.of(3));
    const stat = await staging.writer!.finish();
    await fs.publishStagedFile({ ...staging, file: { ...staging.file, stat } }, "/data/output", { parent, destination: null });
    expect(await backend.readFile("/output")).toEqual(Uint8Array.of(1, 2, 3));
  } finally { await staging.cleanup!.remove(); await staging.cleanup!.close(); }
});
