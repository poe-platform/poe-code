import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { expect, it } from "vitest";
import { resolveFusePath, readFuseFile, readFuseDirectory } from "../src/fs/fuse-runtime.js";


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
