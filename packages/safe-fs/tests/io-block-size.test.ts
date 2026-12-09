import { writeFuseFile, readFuseFileStream, statFusePath } from "../src/fs/fuse-runtime.js";
import { symlinkFusePath, setattrFusePath } from "../src/fs/fuse-path-mutations.js";
import { describe, expect, it } from "vitest";
import type { FuseStat, FuseFileSystem } from "../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { bridgeStats } from "../src/bridge/stats.js";

function geometryFileSystem(preferredSize?: bigint): FuseFileSystem {
  const backing = createMemoryFuseFileSystem();
  const metadata = (stat: FuseStat): FuseStat => {
    const value = { ...stat };
    delete value.ioBlockSize;
    delete value.preferredIoBlockSize;
    return preferredSize === undefined ? value : { ...value, ioBlockSize: preferredSize };
  };
  return new Proxy(backing, {
    get(target, property) {
      if (property === "lookup") return async (...args: Parameters<FuseFileSystem["lookup"]>) => {
        const entry = await target.lookup(...args);
        return { ...entry, attr: metadata(entry.attr) };
      };
      if (property === "getattr") return async (...args: Parameters<FuseFileSystem["getattr"]>) => metadata(await target.getattr(...args));
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

it("memory metadata declares its existing virtual stream preference, not physical allocation", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array(64 * 1024 + 1));
  await symlinkFusePath(fs, "/file", "/link");
  for (const path of ["/", "/file", "/link"]) {
    for (const operation of ["stat", "lstat"] as const) {
      const metadata = await statFusePath(fs, path, { followFinal: operation === "stat" });
      expect(metadata.ioBlockSize).toBe(65536n);
      expect(metadata.allocatedBytes).toBeUndefined();
    }
  }
  const chunks: number[] = [];
  for await (const chunk of readFuseFileStream(fs, "/file")) chunks.push(chunk.length);
  expect(chunks).toEqual([64 * 1024, 1]);
  const explicit: number[] = [];
  for await (const chunk of readFuseFileStream(fs, "/file", { chunkSize: 32768 })) explicit.push(chunk.length);
  expect(explicit).toEqual([32768, 32768, 1]);
  await setattrFusePath(fs, "/file", { size: 0n });
  expect((await statFusePath(fs, "/file")).ioBlockSize).toBe(65536n);
});

const wrappers: Record<string, (backend: FuseFileSystem) => FuseFileSystem> = {
  readonly: backend => createReadOnlyFuseFileSystem(backend),
  mount: backend => createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/volume", core: backend, readOnly: false }]),
  overlay: backend => createOverlayFuseFileSystem({ lower: backend, upper: createMemoryFuseFileSystem() }),
  quota: backend => createQuotaFuseFileSystem(backend, { maxBytes: 1024 }),
};

describe.each(Object.entries(wrappers))("%s preferred I/O metadata", (name, wrap) => {
  it.each([undefined, 1n, 16384n, BigInt(Number.MAX_SAFE_INTEGER)])("preserves known geometry or absence: %s", async preferredSize => {
    const backend = geometryFileSystem(preferredSize);
    await writeFuseFile(backend, "/file", new Uint8Array(3));
    await symlinkFusePath(backend, "/file", "/link");
    const fs = wrap(backend);
    for (const entry of ["file", "link"]) {
      const path = name === "mount" ? `/volume/${entry}` : `/${entry}`;
      for (const operation of ["stat", "lstat"] as const) {
        const metadata = await statFusePath(fs, path, { followFinal: operation === "stat" });
        expect(metadata.ioBlockSize).toBe(preferredSize);
        expect(Object.hasOwn(metadata, "ioBlockSize")).toBe(preferredSize !== undefined);
        expect(metadata.allocatedBytes).toBeUndefined();
      }
    }
  });
});

it.each([undefined, 32768n])("overlay copy-up reports the selected upper geometry: %s", async upperSize => {
  const lower = geometryFileSystem(8192n);
  const upper = geometryFileSystem(upperSize);
  await writeFuseFile(lower, "/file", new Uint8Array([1, 2]));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  expect((await statFusePath(fs, "/file")).ioBlockSize).toBe(8192n);
  await writeFuseFile(fs, "/file", new Uint8Array([3]));
  for (const operation of ["stat", "lstat"] as const) {
    const metadata = await statFusePath(fs, "/file", { followFinal: operation === "stat" });
    expect(metadata.ioBlockSize).toBe(upperSize);
    expect(Object.hasOwn(metadata, "ioBlockSize")).toBe(upperSize !== undefined);
  }
  expect((await statFusePath(lower, "/file")).ioBlockSize).toBe(8192n);
});

it("mount synthetic ancestors do not acquire backing geometry", async () => {
  const fs = createMountFuseFileSystem([{ path: "/", core: geometryFileSystem(), readOnly: false }, { path: "/virtual/nested", core: geometryFileSystem(8192n), readOnly: false }]);
  expect(Object.hasOwn(await statFusePath(fs, "/virtual"), "ioBlockSize")).toBe(false);
});

it.each([1, 16384, 65536, Number.MAX_SAFE_INTEGER])("bridge exposes known preferred I/O size %s", async ioBlockSize => {
  const fs = geometryFileSystem(BigInt(ioBlockSize));
  await writeFuseFile(fs, "/file", new Uint8Array(7));
  const metadata = await statFusePath(fs, "/file");
  expect(bridgeStats(metadata).blksize).toBe(ioBlockSize);
  expect(metadata.allocatedBytes).toBeUndefined();
});

it("bridge legacy fallback does not populate absent canonical metadata", async () => {
  const fs = geometryFileSystem();
  const metadata = await statFusePath(fs, "/");
  expect(bridgeStats(metadata).blksize).toBe(4096);
  expect(Object.hasOwn(metadata, "ioBlockSize")).toBe(false);
});
