import {
  statFusePath,
  readFuseFile,
  mkdirFusePath,
  writeFuseFile
} from "@poe-platform/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { createHash } from "node:crypto";
import path from "node:path";
import { resolveCacheDir } from "@poe-code/cached-resource";

import type { ContextBreakdown } from "./types.js";

const CACHE_VERSION = 2;

export interface TraceFileIdentity {
  mtimeMs: number;
  size: number;
}

interface TokenCacheEntry {
  version: number;
  mtimeMs: number;
  size: number;
  breakdown: ContextBreakdown;
}

export function defaultTraceTokenCacheDir(): string {
  return path.join(resolveCacheDir("poe-code"), "trace-tokens");
}

export async function traceFileIdentity(
  fs: FuseFileSystem,
  filePath: string
): Promise<TraceFileIdentity | undefined> {
  try {
    const stats = await statFusePath(fs, filePath);
    const mtimeMs = stats.mtimeNs === undefined ? undefined : Number(stats.mtimeNs / 1_000_000n);
    if (mtimeMs === undefined || Number.isNaN(mtimeMs)) {
      return undefined;
    }
    return { mtimeMs, size: Number(stats.size) };
  } catch {
    return undefined;
  }
}

export async function readCachedBreakdown(
  fs: FuseFileSystem,
  cacheDir: string,
  filePath: string,
  identity: TraceFileIdentity
): Promise<ContextBreakdown | undefined> {
  let entry: TokenCacheEntry;
  try {
    entry = JSON.parse(
      await readFuseFile(fs, cacheFilePath(cacheDir, filePath)).then((bytes) =>
        new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
      )
    );
  } catch {
    return undefined;
  }

  if (
    entry.version !== CACHE_VERSION ||
    entry.mtimeMs !== identity.mtimeMs ||
    entry.size !== identity.size ||
    typeof entry.breakdown?.measuredTokens !== "number" ||
    entry.breakdown.source !== "exact"
  ) {
    return undefined;
  }

  return entry.breakdown;
}

export async function writeCachedBreakdown(
  fs: FuseFileSystem,
  cacheDir: string,
  filePath: string,
  identity: TraceFileIdentity,
  breakdown: ContextBreakdown
): Promise<void> {
  const entry: TokenCacheEntry = {
    version: CACHE_VERSION,
    mtimeMs: identity.mtimeMs,
    size: identity.size,
    breakdown
  };
  try {
    await mkdirFusePath(fs, cacheDir, { recursive: true });
    await writeFuseFile(
      fs,
      cacheFilePath(cacheDir, filePath),
      new TextEncoder().encode(JSON.stringify(entry))
    );
  } catch {
    // Token caching is best-effort; recomputing on the next view is always safe.
  }
}

function cacheFilePath(cacheDir: string, filePath: string): string {
  const hash = createHash("sha256").update(filePath).digest("hex").slice(0, 32);
  return path.join(cacheDir, `${hash}.json`);
}
