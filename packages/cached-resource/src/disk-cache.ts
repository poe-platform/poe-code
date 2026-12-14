import { openDefaultFileSystem } from "#cached-resource-filesystem";
import { readFuseFile, writeFuseFile, mkdirFusePath, realpathFusePath, renameFusePath, removeFusePath } from "@poe-platform/safe-fs/runtime-core";
import { posixPath, type FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import type { CachedData, CacheConfig } from "./types.js";

const { isAbsolute, join, relative, resolve } = posixPath;

interface DiskCacheDeps {
  fs?: FuseFileSystem;
}

interface ResolveCacheDirDeps {
  env?: Record<string, string | undefined>;
  homedir?: () => string;
}

const TEMP_WRITE_MAX_ATTEMPTS = 3;
const CACHE_PATH_ERROR_MESSAGE = "Cache path must remain inside its configured directory.";

class DiskCacheConfigError extends Error {}

export async function loadFromDisk<T>(
  config: Pick<CacheConfig, "cacheDir" | "cacheName" | "staleTtl">,
  deps: DiskCacheDeps,
): Promise<CachedData<T> | null> {
  if (!Number.isFinite(config.staleTtl) || config.staleTtl < 0) {
    throw new Error("staleTtl must be a finite non-negative number");
  }

  const fs = deps.fs ?? await openDefaultFileSystem("/");
  try {
    const filePath = await resolveCachePath(config, fs);
    const content = new TextDecoder().decode(await readFuseFile(fs, filePath));
    const cached = JSON.parse(content) as unknown;

    if (!isCachedData<T>(cached) || cached.timestamp > Date.now()) {
      return null;
    }

    if (Date.now() - cached.timestamp > config.staleTtl) {
      return null;
    }

    return cached;
  } catch (error) {
    if (error instanceof DiskCacheConfigError) {
      throw error;
    }
    return null;
  } finally {
    if (!deps.fs) await fs.destroy().catch(() => undefined);
  }
}

export async function persist<T>(
  data: T,
  config: Pick<CacheConfig, "cacheDir" | "cacheName">,
  deps: DiskCacheDeps,
): Promise<void> {
  const fs = deps.fs ?? await openDefaultFileSystem("/");
  try {
    await mkdirFusePath(fs, config.cacheDir, { recursive: true });
    const filePath = await resolveCachePath(config, fs);
    const cached: CachedData<T> = {
      data,
      timestamp: Date.now(),
    };
    await writeCacheFile(filePath, JSON.stringify(cached), fs);
  } catch (error) {
    if (error instanceof DiskCacheConfigError) {
      throw error;
    }
    // Disk cache writes are best-effort; callers can still use memory or bundled data.
    return;
  } finally {
    if (!deps.fs) await fs.destroy().catch(() => undefined);
  }
}

export async function removeFromDisk(
  config: Pick<CacheConfig, "cacheDir" | "cacheName">,
  deps: DiskCacheDeps,
): Promise<void> {
  let failed = false;
  const fs = deps.fs ?? await openDefaultFileSystem("/");
  try {
    const filePath = await resolveCachePath(config, fs);
    await removeFusePath(fs, filePath);
  } catch (error) {
    failed = true;
    if (error instanceof Error && error.message === "Cache path must remain inside its configured directory.") {
      return;
    }
    if (!hasCode(error, "ENOENT")) {
      throw error;
    }
  } finally {
    if (!deps.fs) await fs.destroy().catch(error => { if (!failed) throw error; });
  }
}

export function resolveCacheDir(
  appName: string,
  deps?: ResolveCacheDirDeps,
): string {
  const env = deps?.env ?? globalThis.process?.env ?? {};
  const xdgCacheHome = getOwnEnvValue(env, "XDG_CACHE_HOME");
  const home = deps?.homedir?.() ?? getOwnEnvValue(env, "HOME") ?? getOwnEnvValue(env, "USERPROFILE");
  if (!xdgCacheHome?.trim() && !home) throw new Error("An explicit home directory or XDG_CACHE_HOME is required.");
  const cacheRoot = xdgCacheHome && xdgCacheHome.trim().length > 0
    ? xdgCacheHome
    : join(home!, ".cache");
  if (!isAbsolute(cacheRoot)) {
    throw new Error("XDG_CACHE_HOME must be an absolute path");
  }

  const normalizedAppName = appName.trim();
  assertSafeAppName(normalizedAppName);
  const cacheDir = join(cacheRoot, normalizedAppName);

  assertContainedPath(cacheRoot, cacheDir);
  return cacheDir;
}

async function resolveCachePath(
  config: Pick<CacheConfig, "cacheDir" | "cacheName">,
  fs: FuseFileSystem,
): Promise<string> {
  const cachePath = join(config.cacheDir, `${config.cacheName}.json`);
  assertContainedPath(config.cacheDir, cachePath);

  let existingPath = cachePath;
  while (true) {
    try {
      const canonicalExistingPath = await realpathFusePath(fs, existingPath);
      const canonicalCacheDir = await realpathFusePath(fs, config.cacheDir);
      if (canonicalCacheDir !== resolve(config.cacheDir)) {
        throw new DiskCacheConfigError(CACHE_PATH_ERROR_MESSAGE);
      }
      assertContainedPath(canonicalCacheDir, canonicalExistingPath);
      return cachePath;
    } catch (error) {
      if (!hasCode(error, "ENOENT")) {
        throw error;
      }
      const parentPath = resolve(existingPath, "..");
      if (parentPath === existingPath) {
        throw error;
      }
      existingPath = parentPath;
    }
  }
}

async function writeCacheFile(
  filePath: string,
  content: string,
  fs: FuseFileSystem,
): Promise<void> {
  for (let attempt = 1; attempt <= TEMP_WRITE_MAX_ATTEMPTS; attempt += 1) {
    try {
      await writeCacheFileOnce(`${filePath}.${crypto.randomUUID()}.tmp`, filePath, content, fs);
      return;
    } catch (error) {
      if (hasCode(error, "EEXIST") && attempt < TEMP_WRITE_MAX_ATTEMPTS) {
        continue;
      }

      throw error;
    }
  }
}

async function writeCacheFileOnce(
  temporaryPath: string,
  filePath: string,
  content: string,
  fs: FuseFileSystem,
): Promise<void> {
  let temporaryCreated = false;
  try {
    await writeFuseFile(fs, temporaryPath, new TextEncoder().encode(content), { flag: "wx" });
    temporaryCreated = true;
    await renameFusePath(fs, temporaryPath, filePath);
  } catch (error) {
    if (temporaryCreated || !hasCode(error, "EEXIST")) {
      await removeFusePath(fs, temporaryPath).catch(() => undefined);
    }
    throw error;
  }
}

function assertContainedPath(basePath: string, targetPath: string): void {
  const relativePath = relative(resolve(basePath), resolve(targetPath));
  if (relativePath === ".." || relativePath.startsWith("../") || isAbsolute(relativePath)) {
    throw new DiskCacheConfigError(CACHE_PATH_ERROR_MESSAGE);
  }
}

function assertSafeAppName(appName: string): void {
  if (
    appName.length === 0 ||
    appName === "." ||
    appName === ".." ||
    appName.includes("/") ||
    appName.includes("\\")
  ) {
    throw new Error("appName must be a single non-empty directory name");
  }
}

function isCachedData<T>(value: unknown): value is CachedData<T> {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const record = value as Record<string, unknown>;
  return (
    Object.hasOwn(record, "data") &&
    Object.hasOwn(record, "timestamp") &&
    typeof record.timestamp === "number" &&
    Number.isFinite(record.timestamp)
  );
}

function getOwnEnvValue(
  env: Record<string, string | undefined>,
  key: string,
): string | undefined {
  return Object.prototype.hasOwnProperty.call(env, key) ? env[key] : undefined;
}

function hasCode(error: unknown, code: string): error is Error & { code: string } {
  return (
    typeof error === "object" &&
    error !== null &&
    Object.prototype.hasOwnProperty.call(error, "code") &&
    (error as { code?: unknown }).code === code
  );
}
