import { expect, it } from "vitest";
import { setattrFusePath } from "../src/fs/fuse-path-mutations.js";
import { statFusePath } from "../src/fs/fuse-runtime.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";

it.each([
  { target: "blocker/child", code: "ENOTDIR" },
  { target: "link", code: "ELOOP" },
  { target: "missing", code: "ENOENT" },
  { target: "x".repeat(256), code: "ENAMETOOLONG" },
  { target: "é".repeat(128), code: "ENAMETOOLONG" },
  { target: "blocker", code: undefined }
])("updates a lower symlink to $target without changing its target or lower metadata", async ({ target, code }) => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  const low = createNodeFsBridge(lower), high = createNodeFsBridge(upper), bridge = createNodeFsBridge(overlay);
  const times = { atimeNs: 123000000000n, mtimeNs: 234000000000n };
  try {
    await low.writeFile("/blocker", "untouched");
    await low.symlink(target, "/link");
    const before = await statFusePath(lower, "/link", { followFinal: false });
    const blocker = await statFusePath(lower, "/blocker");
    await expect(setattrFusePath(overlay, "/link", times, { followFinal: false })).resolves.toMatchObject(times);
    expect(await statFusePath(overlay, "/link", { followFinal: false })).toMatchObject({ type: "symlink", ...times });
    expect(await statFusePath(upper, "/link", { followFinal: false })).toMatchObject(times);
    expect(await statFusePath(lower, "/link", { followFinal: false })).toEqual(before);
    expect(await statFusePath(lower, "/blocker")).toEqual(blocker);
    expect(await bridge.readlink("/link")).toBe(target);
    expect(await low.readlink("/link")).toBe(target);
    expect((await bridge.readdir("/")).sort()).toEqual(["blocker", "link"]);
    expect(await high.readdir("/")).toEqual(["link"]);
    expect(await bridge.readFile("/blocker", "utf8")).toBe("untouched");
    if (code) await expect(bridge.readFile("/link", "utf8")).rejects.toMatchObject({ code });
    else expect(await bridge.readFile("/link", "utf8")).toBe("untouched");
  } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});

it("retains lower authority after copying a link with a non-directory target prefix", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  const low = createNodeFsBridge(lower), high = createNodeFsBridge(upper), bridge = createNodeFsBridge(overlay);
  try {
    await low.writeFile("/blocker", "untouched");
    await low.symlink("blocker/child", "/link");
    await setattrFusePath(overlay, "/link", { mtimeNs: 234000000000n }, { followFinal: false });
    await high.mkdir("/blocker");
    await high.writeFile("/blocker/child", "upper");
    await expect(bridge.readFile("/link", "utf8")).rejects.toMatchObject({ code: "ENOTDIR" });
    await low.unlink("/blocker");
    await low.mkdir("/blocker");
    await low.writeFile("/blocker/child", "lower");
    expect(await bridge.readFile("/link", "utf8")).toBe("upper");
    await low.unlink("/link");
    await expect(bridge.readFile("/link", "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});
