import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { mkdirFusePath, renameFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, resolveFusePath, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { toByteSource } from "../src/contracts/io.js";

for (const operation of ["write", "remove"] as const) {
  it(`confined conditional ${operation} retains ancestry and entry revision`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work/sub", { recursive: true });
    await mkdirFusePath(fs, "/private");
    for (const path of ["/work/sub/target", "/private/target"]) await writeFuseFile(fs, path, Buffer.from("old"));
    const parent = await resolveFusePath(fs, "/work/sub");
    const expected = (await statFusePath(fs, "/work/sub/target")).revision!;
    const confined = scopeFuseFileSystem(fs, () => {}, new AbortController().signal,
      { writableRoots: [{ ino: parent.ino, ancestors: parent.ancestors }] });
    const name = Buffer.from("target");
    const mutate = async () => operation === "write"
      ? confined.publish!(parent.ino, name, toByteSource("new"), { expected })
      : confined.unlink!(parent.ino, name, { expected });
    try {
      await writeFuseFile(fs, "/work/sub/target", Buffer.from("old"));
      await expect(mutate()).rejects.toMatchObject({ code: "EAGAIN" });
      await renameFusePath(fs, "/work/sub", "/work/retired");
      await symlinkFusePath(fs, "/private", "/work/sub");
      await expect(mutate()).rejects.toMatchObject({ code: "EAGAIN" });
      expect(Buffer.from(await readFuseFile(fs, "/private/target")).toString()).toBe("old");
      expect(Buffer.from(await readFuseFile(fs, "/work/retired/target")).toString()).toBe("old");
    } finally { await confined.destroy(); await parent.forget(); await fs.destroy(); }
  });
}

it("confined conditional mutations create, update and remove their owned file", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const parent = await resolveFusePath(fs, "/work");
  const confined = scopeFuseFileSystem(fs, () => {}, new AbortController().signal,
    { writableRoots: [{ ino: parent.ino, ancestors: parent.ancestors }] });
  const name = Buffer.from("new");
  try {
    const created = await confined.publish!(parent.ino, name, toByteSource("old"), { expected: null });
    const updated = await confined.publish!(parent.ino, name, toByteSource("new"), { expected: created.attr.revision! });
    try {
      await expect(confined.unlink!(parent.ino, name, { expected: created.attr.revision! })).rejects.toMatchObject({ code: "EAGAIN" });
      await confined.unlink!(parent.ino, name, { expected: updated.attr.revision! });
      await expect(statFusePath(fs, "/work/new")).rejects.toMatchObject({ code: "ENOENT" });
    } finally { await confined.forget(created.ino, 1); await confined.forget(updated.ino, 1); }
  } finally { await confined.destroy(); await parent.forget(); await fs.destroy(); }
});
