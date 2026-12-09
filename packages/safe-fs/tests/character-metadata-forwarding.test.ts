import { writeFuseFile, statFusePath } from "../src/fs/fuse-runtime.js";
import { symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { expect, it } from "vitest";
import type { FuseStat, FuseFileSystem } from "../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";

function characterMetadataFileSystem(numbers: Pick<FuseStat, "rdevMajor" | "rdevMinor">): FuseFileSystem {
  const backing = createMemoryFuseFileSystem();
  const metadata = (stat: FuseStat): FuseStat => stat.type === "file" ? { ...stat, type: "character", mode: 0o020666, ...numbers } : stat;
  return new Proxy(backing, { get(target, property) {
    if (property === "lookup") return async (...args: Parameters<FuseFileSystem["lookup"]>) => {
      const entry = await target.lookup(...args);
      return { ...entry, attr: metadata(entry.attr) };
    };
    if (property === "getattr") return async (...args: Parameters<FuseFileSystem["getattr"]>) => metadata(await target.getattr(...args));
    const value = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

for (const kind of ["readonly", "mount", "overlay"] as const) {
  it.each([
    { label: "known", numbers: { rdevMajor: 7n, rdevMinor: 11n } },
    { label: "zero", numbers: { rdevMajor: 0n, rdevMinor: 0n } },
    { label: "unknown", numbers: {} },
    { label: "major only", numbers: { rdevMajor: 7n } },
    { label: "minor only", numbers: { rdevMinor: 11n } },
  ] satisfies { label: string; numbers: Pick<FuseStat, "rdevMajor" | "rdevMinor"> }[])(`${kind} preserves $label character-device numbers`, async ({ numbers }) => {
    const source = characterMetadataFileSystem(numbers);
    await writeFuseFile(source, "/node", new Uint8Array());
    await symlinkFusePath(source, "/node", "/link");
    const upper = createMemoryFuseFileSystem();
    const fs = kind === "readonly" ? createReadOnlyFuseFileSystem(source)
      : kind === "mount" ? createMountFuseFileSystem([{ path: "/", core: upper, readOnly: false }, { path: "/devices", core: source, readOnly: false }])
        : createOverlayFuseFileSystem({ lower: source, upper });
    for (const operation of ["stat", "lstat"] as const) {
      const stat = await statFusePath(fs, kind === "mount" ? "/devices/node" : "/node", { followFinal: operation === "stat" });
      expect(stat.type).toBe("character");
      expect(stat.mode).toBe(0o020666);
      for (const field of ["rdevMajor", "rdevMinor"] as const) {
        expect(stat[field]).toBe(numbers[field]);
        expect(Object.hasOwn(stat, field)).toBe(Object.hasOwn(numbers, field));
      }
    }
    const linkPath = kind === "mount" ? "/devices/link" : "/link";
    const target = await statFusePath(fs, linkPath);
    expect(target.type).toBe("character");
    for (const field of ["rdevMajor", "rdevMinor"] as const) {
      expect(target[field]).toBe(numbers[field]);
      expect(Object.hasOwn(target, field)).toBe(Object.hasOwn(numbers, field));
    }
    const link = await statFusePath(fs, linkPath, { followFinal: false });
    expect(link.type).toBe("symlink");
    expect(Object.hasOwn(link, "rdevMajor")).toBe(false);
    expect(Object.hasOwn(link, "rdevMinor")).toBe(false);
    await fs.destroy(); await source.destroy(); await upper.destroy();
  });
}
