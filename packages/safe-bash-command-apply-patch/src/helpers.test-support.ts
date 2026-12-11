import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { CommandRegistry, toByteSource, type CommandDefinition } from "safe-bash-contracts";
import type { FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { PagedStorageCache } from "@poe-code/safe-fs/storage";
import type { TestContext } from "node:test";

/** Force eviction without scaling command fixtures to the production budget. */
export function limitDocumentCache(t: TestContext, pages: number): void {
  const acquire = PagedStorageCache.prototype.acquire;
  t.mock.method(PagedStorageCache.prototype, "acquire", function(this: PagedStorageCache) {
    Reflect.set(this, "maxPages", pages);
    return acquire.call(this);
  });
}

export async function fixture(files: Record<string, string | Uint8Array> = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  for (const [path, contents] of Object.entries(files)) {
    await writeFuseFile(fs, `/work/${path}`, typeof contents === "string" ? new TextEncoder().encode(contents) : contents);
  }
  return fs;
}

export async function run(command: string, args: readonly string[], options: {
  fs: FuseFileSystem; commands: readonly CommandDefinition[]; stdin: string;
}) {
  const registry = new CommandRegistry();
  for (const definition of options.commands) registry.register(definition);
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const result = await registry.get(command)!.execute({
    command, args, cwd: "/work", env: {}, fs: options.fs,
    signal: new AbortController().signal, stdin: toByteSource(options.stdin),
    stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
    stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}
