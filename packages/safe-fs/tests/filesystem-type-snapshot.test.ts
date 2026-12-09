import { expect, it, onTestFinished } from "vitest";
import type { FuseStat, FuseFileSystem } from "../src/contracts/fuse.js";
import { readFuseFile, writeFuseFile, resolveFusePath, statFusePath } from "../src/fs/fuse-runtime.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";

const views = [
  { name: "readonly", wrap: (fs: FuseFileSystem) => createReadOnlyFuseFileSystem(fs) },
  { name: "mount", wrap: (fs: FuseFileSystem) => createMountFuseFileSystem([{ path: "/", core: fs, readOnly: false }]) },
  { name: "overlay", wrap: (fs: FuseFileSystem) => {
    const upper = createMemoryFuseFileSystem();
    onTestFinished(() => upper.destroy());
    return createOverlayFuseFileSystem({ upper, lower: fs });
  } },
];

for (const view of views) for (const method of ["stat", "lstat"] as const) {
  it(`${view.name} ${method} snapshots filesystemType once per metadata snapshot without a live accessor`, async () => {
    const backing = createMemoryFuseFileSystem();
    onTestFinished(() => backing.destroy());
    await writeFuseFile(backing, "/file", Uint8Array.of(7));
    const entry = await resolveFusePath(backing, "/file");
    onTestFinished(() => entry.forget());
    let filesystemType = "fixture";
    let reads = 0;
    let sizeReads = 0;
    const metadata: FuseStat = {
      ...entry.attr,
      get size() { sizeReads++; return 1n; },
      get filesystemType() { reads++; return filesystemType; },
    };
    const provider = new Proxy(backing, { get(target, key) {
      if (key === "lookup") return async (...args: Parameters<typeof backing.lookup>) => {
        const found = await target.lookup(...args);
        return found.ino === entry.ino ? { ...found, attr: metadata } : found;
      };
      if (key === "getattr") return async (...args: Parameters<typeof backing.getattr>) => args[0] === entry.ino ? metadata : target.getattr(...args);
      const member: unknown = Reflect.get(target, key, target);
      return typeof member === "function" ? member.bind(target) : member;
    } });
    const fs = view.wrap(provider);
    onTestFinished(() => fs.destroy());
    const snapshot = await statFusePath(fs, "/file", { followFinalSymlink: method === "stat" });
    expect(snapshot.filesystemType).toBe("fixture");
    expect(reads).toBe(sizeReads);
    const firstReads = reads;
    const descriptor = Object.getOwnPropertyDescriptor(snapshot, "filesystemType");
    expect(descriptor?.value).toBe("fixture");
    expect(descriptor?.get).toBeUndefined();
    filesystemType = "changed-fixture";
    expect(snapshot.filesystemType).toBe("fixture");
    expect((await statFusePath(fs, "/file", { followFinalSymlink: method === "stat" })).filesystemType).toBe("changed-fixture");
    expect(reads).toBe(firstReads * 2);
    expect(reads).toBe(sizeReads);
    expect(await readFuseFile(backing, "/file")).toEqual(Uint8Array.of(7));
  });
}
