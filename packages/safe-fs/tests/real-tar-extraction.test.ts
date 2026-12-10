import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { mkdirFusePath, renameFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseDirectory, resolveFusePath } from "../src/fs/fuse-runtime.js";

const bytes = (text: string) => new TextEncoder().encode(text);


it("rejects directory creation below an extraction mount whose outer ancestor changed", async () => {
  const root = createMemoryFuseFileSystem();
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(root, "/outer");
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false }, { path: "/outer/mount", core: backing, readOnly: false },
  ]);
  try {
    const directory = await resolveFusePath(fs, "/outer/mount");
    try {
      await renameFusePath(root, "/outer", "/saved");
      await mkdirFusePath(root, "/outer");
      await expect(fs.mkdir!(directory.ino, bytes("new"), 0o700, { expected: null, ancestors: directory.ancestors }))
        .rejects.toMatchObject({ code: "EAGAIN" });
      expect(await readFuseDirectory(backing, "/")).toEqual([]);
    } finally { await directory.forget(); }
  } finally { await fs.destroy(); await backing.destroy(); await root.destroy(); }
});
