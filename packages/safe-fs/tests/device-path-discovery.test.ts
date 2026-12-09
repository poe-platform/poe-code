import { afterEach, expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { rootFuseFileSystem } from "../src/fs/fuse-rooted.js";
import { mkdirFusePath, renameFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { realpathFusePath, resolveFusePath, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { FsError } from "../src/contracts/errors.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function fixture() {
  const memory = createMemoryFuseFileSystem();
  cleanup.push(() => memory.destroy());
  await mkdirFusePath(memory, "/machine/a/b/c/d/e", { recursive: true });
  await mkdirFusePath(memory, "/outside");
  await writeFuseFile(memory, "/machine/a/b/c/d/e/file", new TextEncoder().encode("content"));
  await writeFuseFile(memory, "/outside/secret", new TextEncoder().encode("secret"));
  for (const [name, target] of [["relative", "a/b/c/d/e"], ["absolute", "/machine/a/b/c/d/e"], ["escape", "/outside"], ["null", "/machine/dev/null"], ["loop", "loop"]]) {
    await symlinkFusePath(memory, target!, `/machine/${name}`);
  }
  const root = await resolveFusePath(memory, "/machine");
  cleanup.push(root.forget);
  const rooted = rootFuseFileSystem(memory, root), view = createDeviceFuseFileSystem(rooted);
  cleanup.push(() => view.destroy());
  return { memory, rooted, view };
}

test("device discovery visits each native path component once", async () => {
  const { rooted, view } = await fixture();
  const lookup = vi.spyOn(rooted, "lookup");
  expect((await statFusePath(view, "/a/b/c/d/e/file")).type).toBe("file");
  expect(lookup).toHaveBeenCalledTimes(6);
});

for (const [path, canonical, type] of [
  ["/", "/", "directory"], ["/a/b/c", "/a/b/c", "directory"],
  ["/relative/file", "/a/b/c/d/e/file", "file"], ["/absolute/file", "/a/b/c/d/e/file", "file"],
  ["/null", "/dev/null", "character"], ["/a/../a/b", "/a/b", "directory"],
  ["/dev/null", "/dev/null", "character"], ["/a/b/", "/a/b", "directory"],
]) test(`device discovery resolves ${path} through the shared inode walk`, async () => {
  const { view } = await fixture();
  expect((await statFusePath(view, path!)).type).toBe(type);
  expect(await realpathFusePath(view, path!)).toBe(canonical);
});

for (const [path, code] of [
  ["/escape/secret", "EACCES"], ["/null/child", "ENOTDIR"], ["/loop", "ELOOP"],
  ["/missing/child", "ENOENT"], ["/a/b/c/d/e/file/child", "ENOTDIR"], ["/dev/null/../a", "ENOTDIR"],
]) test(`device discovery preserves ${code} for ${path}`, async () => {
  const { view } = await fixture();
  await expect(statFusePath(view, path!)).rejects.toMatchObject({ code });
  await expect(realpathFusePath(view, path!)).rejects.toMatchObject({ code });
});

test("device discovery observes changed symlinks on each call", async () => {
  const { memory, view } = await fixture();
  expect((await statFusePath(view, "/a/b/c")).type).toBe("directory");
  await renameFusePath(memory, "/machine/a", "/machine/old");
  await symlinkFusePath(memory, "/outside", "/machine/a");
  await expect(realpathFusePath(view, "/a/secret")).rejects.toMatchObject({ code: "EACCES" });
});

test("device discovery honors overridden backend metadata", async () => {
  const { rooted, view } = await fixture();
  const lookup = vi.spyOn(rooted, "lookup").mockRejectedValue(new FsError("EACCES"));
  await expect(statFusePath(view, "/a/b/c")).rejects.toMatchObject({ code: "EACCES" });
  expect(lookup).toHaveBeenCalledTimes(1);
});

test("device discovery stops when cancellation arrives during a metadata check", async () => {
  const { rooted, view } = await fixture();
  const controller = new AbortController(), reason = new Error("cancelled"), lookup = rooted.lookup;
  const called = vi.spyOn(rooted, "lookup").mockImplementationOnce(async (...args) => {
    const entry = await lookup(...args);
    controller.abort(reason);
    return entry;
  });
  await expect(statFusePath(view, "/a/b/c", { signal: controller.signal })).rejects.toBe(reason);
  expect(called).toHaveBeenCalledTimes(1);
});

test("device discovery preserves explicit path limits before backend acquisition", async () => {
  const { rooted, view } = await fixture();
  const lookup = vi.spyOn(rooted, "lookup"), getattr = vi.spyOn(rooted, "getattr");
  await expect(statFusePath(view, "/a/b/c", { pathLimits: { maxPathComponents: 2 } })).rejects.toMatchObject({ code: "ENAMETOOLONG" });
  expect(lookup).not.toHaveBeenCalled(); expect(getattr).not.toHaveBeenCalled();
});
