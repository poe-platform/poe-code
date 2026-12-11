import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { mkdirFusePath, removeFusePath, renameFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (value: string) => new TextEncoder().encode(value);
function fixture() {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ upper, lower });
  onTestFinished(async () => { await fs.destroy(); await lower.destroy(); await upper.destroy(); });
  return { fs, upper, lower };
}

it.each(["file", "symlink", "directory"] as const)("%s removal does not scan unrelated copied symlink origins", async type => {
  const { fs, upper, lower } = fixture();
  await writeFuseFile(lower, "/file", bytes("value"));
  for (let index = 0; index < 1024; index++) {
    await symlinkFusePath(lower, "/file", `/s${index}`);
    await renameFusePath(fs, `/s${index}`, `/m${index}`);
  }
  for (let index = 0; index < 64; index++) {
    if (type === "file") await writeFuseFile(upper, `/target${index}`, bytes("value"));
    else if (type === "symlink") {
      await symlinkFusePath(lower, "/file", `/source${index}`);
      await renameFusePath(fs, `/source${index}`, `/target${index}`);
    } else await mkdirFusePath(upper, `/target${index}`);
  }
  let visits = 0;
  const entries = Map.prototype[Symbol.iterator];
  const spy = vi.spyOn(Map.prototype, Symbol.iterator).mockImplementation(function (this: Map<unknown, unknown>) {
    const iterator = entries.call(this), next = iterator.next.bind(iterator);
    iterator.next = () => {
      const entry = next(), value: unknown = entry.value?.[1];
      if (!entry.done && value && typeof value === "object" && "source" in value
        && "target" in value && typeof value.target === "string" && "moves" in value
        && Array.isArray(value.moves)) visits++;
      return entry;
    };
    return iterator;
  });
  try {
    for (let index = 0; index < 64; index++) await removeFusePath(fs, `/target${index}`, { recursive: type === "directory" });
  } finally { spy.mockRestore(); }
  for (let index = 0; index < 64; index++)
    await expect(statFusePath(fs, `/target${index}`, { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFuseFile(fs, "/m0")).toEqual(bytes("value"));
  expect(visits).toBeLessThan(4096);
});

it.each(["remove", "replace", "destroy"] as const)("%s releases copied descendant proofs and retained overlay inodes", async operation => {
  const { fs, upper, lower } = fixture();
  await mkdirFusePath(lower, "/source/sub", { recursive: true });
  await writeFuseFile(lower, "/source/sub/file", bytes("value"));
  await symlinkFusePath(lower, "file", "/source/sub/relative");
  await symlinkFusePath(lower, "/source/sub/file", "/source/sub/absolute");
  await renameFusePath(fs, "/source", "/target");
  const target = await fs.lookup(fs.root, bytes("target"));
  const sub = await fs.lookup(target.ino, bytes("sub"));
  const relative = await fs.lookup(sub.ino, bytes("relative"));
  const absolute = await fs.lookup(sub.ino, bytes("absolute"));
  for (const entry of [relative, absolute, sub, target]) await fs.forget(entry.ino, 1);
  if (operation === "remove") await removeFusePath(fs, "/target", { recursive: true });
  else if (operation === "replace") {
    // Replacing the backing directory makes acquire retire the old subtree,
    // including descendants held only by their copied-link proofs.
    await removeFusePath(upper, "/target", { recursive: true });
    await mkdirFusePath(upper, "/target");
    expect((await statFusePath(fs, "/target")).type).toBe("directory");
  } else await fs.destroy();
  for (const entry of [relative, absolute, sub, target])
    await expect(fs.getattr(entry.ino)).rejects.toMatchObject({ code: "EBADF" });
  expect(await readFuseFile(lower, "/source/sub/relative")).toEqual(bytes("value"));
  expect(await readFuseFile(lower, "/source/sub/absolute")).toEqual(bytes("value"));
});
