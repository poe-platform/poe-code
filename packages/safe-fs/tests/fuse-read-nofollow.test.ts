import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { readFuseFile, readFuseFileStream, resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, renameFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";

it.each([false, true])("refuses final symlinks before opening content (stream=%s)", async stream => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/outside", new TextEncoder().encode("secret"));
    await symlinkFusePath(fs, "/outside", "/link");
    const open = vi.spyOn(fs, "open");
    const reading = stream ? readFuseFileStream(fs, "/link", { noFollow: true }).next() : readFuseFile(fs, "/link", { noFollow: true });
    await expect(reading).rejects.toMatchObject({ code: "ELOOP" });
    expect(open).not.toHaveBeenCalled();
  } finally { await fs.destroy(); }
});

it.each([false, true])("reads relative to a retained directory after its path is replaced (stream=%s)", async stream => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/logs");
  await writeFuseFile(fs, "/logs/file", new TextEncoder().encode("original"));
  const root = await resolveFusePath(fs, "/logs");
  try {
    await renameFusePath(fs, "/logs", "/old");
    await mkdirFusePath(fs, "/logs");
    await writeFuseFile(fs, "/logs/file", new TextEncoder().encode("replacement"));
    const options = { root: root.ino, noFollow: true };
    const chunks: Uint8Array[] = [];
    if (stream) for await (const chunk of readFuseFileStream(fs, "/file", options)) chunks.push(chunk);
    else chunks.push(await readFuseFile(fs, "/file", options));
    expect(new TextDecoder().decode(chunks[0])).toBe("original");
  } finally { await root.forget(); await fs.destroy(); }
});
