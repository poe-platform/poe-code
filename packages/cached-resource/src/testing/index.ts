import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { dirname, mkdirFusePath, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { vi, onTestFinished } from "vitest";
import type { CachedData } from "../types.js";
import type { CachedResource, CacheStats } from "../create-cached-resource.js";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";

export type MockCachedResource<T> = {
  [K in keyof CachedResource<T>]: CachedResource<T>[K] extends (...args: infer A) => infer R
    ? ReturnType<typeof vi.fn<(...args: A) => R>>
    : CachedResource<T>[K];
};

export async function createMemFs(files: Record<string, string> = {}): Promise<FuseFileSystem> {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [path, content] of Object.entries(files)) {
    await mkdirFusePath(fs, dirname(path), { recursive: true });
    await writeFuseFile(fs, path, new TextEncoder().encode(content));
  }
  return fs;
}

export function createMockCachedResource<T>(bundledData: T): MockCachedResource<T> {
  const defaultResult: CachedData<T> = { data: bundledData, timestamp: 0 };
  const defaultStats: CacheStats = { memoryCacheSize: 0, memoryCacheMax: 0, cacheDir: "" };

  return {
    get: vi.fn<(options?: import("../types.js").FetchOptions) => Promise<CachedData<T>>>()
      .mockResolvedValue(defaultResult),
    refresh: vi.fn<() => Promise<CachedData<T>>>()
      .mockResolvedValue(defaultResult),
    clear: vi.fn<() => Promise<void>>()
      .mockResolvedValue(undefined),
    stats: vi.fn<() => CacheStats>()
      .mockReturnValue(defaultStats),
  };
}
