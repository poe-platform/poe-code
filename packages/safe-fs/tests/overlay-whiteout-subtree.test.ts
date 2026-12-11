import { expect, it, onTestFinished, vi } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { mkdirFusePath, removeFusePath, renameFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (value: string) => new TextEncoder().encode(value);
function fixture() {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ upper, lower });
  onTestFinished(async () => { await fs.destroy(); await lower.destroy(); await upper.destroy(); });
  return { fs, upper, lower };
}

it.each(["remove", "rename"])("%s reclaims nested markers without touching a sibling with the same prefix", async operation => {
  const { fs, upper, lower } = fixture();
  for (const path of ["/a/nested", "/ab/nested", "/target/nested"]) {
    await mkdirFusePath(lower, path, { recursive: true });
    await mkdirFusePath(upper, path, { recursive: true });
    await writeFuseFile(lower, `${path}/hidden`, bytes("lower"));
    await removeFusePath(fs, `${path}/hidden`);
    await removeFusePath(fs, path, { recursive: true });
    await mkdirFusePath(fs, path);
  }
  await removeFusePath(fs, "/target/nested", { recursive: true });
  if (operation === "remove") await removeFusePath(fs, "/a", { recursive: true });
  else {
    await renameFusePath(fs, "/a", "/target");
    expect(await readFuseDirectory(fs, "/target/nested")).toEqual([]);
  }
  await mkdirFusePath(fs, "/a");
  expect(await readFuseDirectory(fs, "/a")).toEqual([]);
  expect(await readFuseDirectory(fs, "/ab/nested")).toEqual([]);
  expect(await readFuseFile(lower, "/a/nested/hidden")).toEqual(bytes("lower"));
  expect(await readFuseFile(lower, "/ab/nested/hidden")).toEqual(bytes("lower"));
});

it.each(["rmdir", "rename"] as const)("failed %s keeps descendant markers until a successful retry", async operation => {
  const { fs, upper, lower } = fixture();
  for (const path of ["/a", "/ab", "/target"]) {
    await mkdirFusePath(lower, path);
    await mkdirFusePath(upper, path);
    await writeFuseFile(lower, `${path}/hidden`, bytes("lower"));
    await removeFusePath(fs, `${path}/hidden`);
  }
  const spy = vi.spyOn(upper, operation).mockRejectedValueOnce(new FsError("EIO"));
  const mutate = () => operation === "rmdir"
    ? removeFusePath(fs, "/a", { recursive: true })
    : renameFusePath(fs, "/a", "/target");
  try { await expect(mutate()).rejects.toMatchObject({ code: "EIO" }); }
  finally { spy.mockRestore(); }
  for (const path of ["/a", "/ab", "/target"]) expect(await readFuseDirectory(fs, path)).toEqual([]);
  await mutate();
  await mkdirFusePath(fs, "/a");
  for (const path of ["/a", "/ab", "/target"]) {
    expect(await readFuseDirectory(fs, path)).toEqual([]);
    expect(await readFuseFile(lower, `${path}/hidden`)).toEqual(bytes("lower"));
  }
});
