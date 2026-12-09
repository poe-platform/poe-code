import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { expect, it } from "vitest";
import type { CommandContext } from "safe-bash-contracts";
import { resolveFusePath, writeFuseFile, readFuseFile, readFuseDirectory } from "../src/fs/fuse-runtime.js";
import { resolveFuseParent } from "../src/fs/fuse-path-mutations.js";
import { stageMoveReplacement } from "../../safe-bash/src/commands/move-staging.js";

for (const failure of ["none", "read", "write", "publish", "abort"]) it(`native move publication preserves bounded I/O and cleanup: ${failure}`, async () => {
  const controller = new AbortController();
  const fault = new Error(failure);
  const size = 1024 * 1024;
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/source", new Uint8Array(size).fill(9));
  const fs = memory;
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
    expect((await readFuseDirectory(memory, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(failure === "none" ? ["source", "target"] : ["source"]);
  } finally { await entry.forget(); await parent.forget(); await sourceParent.forget(); await fs.destroy(); }
});

it("mounted anonymous staging writers publish through the same mount", async () => {
  const backend = createMemoryFuseFileSystem(), root = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/data", core: backend, readOnly: false }]);
  const parent = await resolveFusePath(fs, "/data");
  const staging = await fs.createAnonymous!(parent.ino, 0o600);
  try {
    await fs.write!(staging.ino, staging.fh, 0n, Uint8Array.of(1, 2));
    await fs.write!(staging.ino, staging.fh, 2n, Uint8Array.of(3));
    expect(await readFuseDirectory(backend, "/")).toEqual([]);
    const published = await fs.link!(staging.ino, parent.ino, new TextEncoder().encode("output"));
    await fs.forget(published.ino, 1);
    expect(await readFuseFile(backend, "/output")).toEqual(Uint8Array.of(1, 2, 3));
  } finally { await fs.release(staging.ino, staging.fh); await fs.forget(staging.ino, 1); await parent.forget(); await fs.destroy(); await backend.destroy(); await root.destroy(); }
});
