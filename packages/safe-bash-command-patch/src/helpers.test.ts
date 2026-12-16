import type { TestContext } from "node:test";
import { PagedStorage, PagedStorageCache } from "@poe-code/safe-fs/storage";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { dirname } from "node:path";
import { toByteSource, type ByteSink, type ByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createPatchCommand, type DiffPatchOptions } from "./index.js";

export type Files = Readonly<Record<string, string | Uint8Array>>;

export async function filesystem(files: Files = {}): Promise<FuseFileSystem> {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  for (const [path, text] of Object.entries(files)) {
    assert(path && !path.startsWith("/") && !path.split("/").includes(".."));
    await mkdirFusePath(fs, `/work/${dirname(path)}`, { recursive: true });
    await writeFuseFile(fs, `/work/${path}`, typeof text === "string" ? Buffer.from(text) : text);
  }
  return fs;
}

interface RunOptions {
  readonly env?: Record<string, string>;
  readonly fs?: FuseFileSystem;
  readonly fuse?: FuseFileSystem;
  readonly files?: Files;
  readonly input?: string | Uint8Array | ByteSource;
  readonly options?: DiffPatchOptions;
  readonly signal?: AbortSignal;
  readonly stdout?: ByteSink;
}

export async function run(tool: "patch", args: readonly string[], options: RunOptions = {}) {
  const fs = options.fs ?? await filesystem(options.files);
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const command = createPatchCommand(options.options);
  const input = options.input ?? "";
  const result = await command.execute({
    command: tool, args, fs: options.fuse ?? fs, cwd: "/work", env: options.env ?? {},
    signal: options.signal ?? new AbortController().signal,
    stdin: typeof input === "string" || input instanceof Uint8Array ? toByteSource(input) : input,
    stdout: options.stdout ?? { async write(chunk) { stdout.push(chunk.slice()); } },
    stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8"), fs };
}

export async function contents(fs: FuseFileSystem, path: string): Promise<string> {
  return Buffer.from(await readFuseFile(fs, `/work/${path}`)).toString("utf8");
}

export const replacement = "--- target\n+++ target\n@@ -1 +1 @@\n-old\n+new\n";

/** Exercise real eviction with small explicit capacities, without adding command options. */
export function storageBudget(t: TestContext, pages: number): void {
  const stores = new Set<PagedStorage>(), caches = new Set<PagedStorageCache>();
  const allocate = PagedStorage.prototype.allocate;
  t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
    stores.add(this);
    Reflect.set(this, "maxPages", pages);
    const cache: PagedStorageCache | undefined = Reflect.get(this, "cache");
    if (cache) { caches.add(cache); Reflect.set(cache, "maxPages", pages); }
    return allocate.call(this, length);
  });
  const retain = PagedStorageCache.prototype.retain;
  t.mock.method(PagedStorageCache.prototype, "retain", function (this: PagedStorageCache, ...args: Parameters<typeof retain>) {
    retain.apply(this, args);
    assert.ok(this.residentBytes <= pages * this.pageBytes, "shared cache exceeds the explicit budget");
  });
  t.after(() => {
    assert.ok(stores.size > 0);
    for (const storage of stores) assert.equal(Reflect.get(storage, "pages").size, 0, "store released all pages");
    for (const cache of caches) assert.equal(cache.residentBytes, 0, "shared cache released all pages");
  });
}
