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
    command: tool, args, fs: options.fuse ?? fs, cwd: "/work", env: {},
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
