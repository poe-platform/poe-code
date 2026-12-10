import { mkdirFusePath, readFuseFile, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { dirname } from "node:path";
import { toByteSource, type ByteSink, type ByteSource } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createDiffPatchCommands, type DiffPatchOptions } from "../../../src/commands/diff-patch/index.js";

export type Files = Readonly<Record<string, string | Uint8Array>>;

export async function filesystem(files: Files = {}): Promise<ReturnType<typeof createMemoryFuseFileSystem>> {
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
  readonly files?: Files;
  readonly input?: string | Uint8Array | ByteSource;
  readonly options?: DiffPatchOptions;
  readonly signal?: AbortSignal;
  readonly stdout?: ByteSink;
}

export async function run(tool: "diff" | "patch", args: readonly string[], options: RunOptions = {}) {
  const fs = options.fs ?? await filesystem(options.files);
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const command = createDiffPatchCommands(options.options).find(item => item.name === tool)!;
  const input = options.input ?? "";
  const result = await command.execute({
    command: tool, args, fs: fs, cwd: "/work", env: {},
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
