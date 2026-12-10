import { readFuseFile, statFusePath, type EntryComparison, type FileStat, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import type { FsOptions } from "../../../../../src/contracts/filesystem.js";

import { createMemoryFuseFileSystem } from "../../../../../src/fs/memory/index.js";

export const bytes = (value: string): Uint8Array => new TextEncoder().encode(value);
export const text = async (filesystem: FuseFileSystem, path: string): Promise<string> => new TextDecoder().decode(await readFuseFile(filesystem, path));

export function wrapped(filesystem: FuseFileSystem, overrides: Partial<FuseFileSystem>): FuseFileSystem {
  return new Proxy(filesystem, {
    get(target, property) {
      if (Object.hasOwn(overrides, property)) return Reflect.get(overrides, property);
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function opaque(filesystem: FuseFileSystem, overrides: Partial<FuseFileSystem> = {}): FuseFileSystem {
  const strip = (stat: FileStat): FileStat => {
    const { identityScope: ignoredScope, dev: ignoredDevice, ino: ignoredInode, ...remaining } = stat;
    return remaining;
  };
  return wrapped(filesystem, {
    stat: async (path, options) => strip(await statFusePath(filesystem, path, options)),
    lstat: async (path, options) => strip(await statFusePath(filesystem, path, {followFinal:false,...options})),
    compareEntry: undefined,
    ...overrides,
  } as Partial<FuseFileSystem>);
}

export async function comparison(filesystem: FuseFileSystem, path: string, peer: FuseFileSystem, peerPath: string, options?: FsOptions): Promise<EntryComparison> {
  assert.equal(typeof filesystem.compareEntry, "function", "NOT_IMPLEMENTED: approved public FileSystem.compareEntry");
  return filesystem.compareEntry!(path, peer, peerPath, options);
}

export async function seeded(): Promise<FuseFileSystem> {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/source", bytes("source sentinel"));
  await writeFuseFile(filesystem, "/target", bytes("target sentinel"));
  return filesystem;
}
