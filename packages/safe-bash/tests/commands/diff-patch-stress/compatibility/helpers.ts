import { mkdirFusePath, readFuseFile, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { dirname } from "node:path";
import { toByteSource } from "../../../../src/contracts/index.js";
import { createDiffPatchCommands, diffPatchCommands } from "../../../../src/commands/diff-patch/index.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/index.js";

export type Files = Readonly<Record<string, string>>;
export type Snapshot = Record<string, Buffer | null>;
export type Tool = "diff" | "patch";
export interface Result { exitCode: number; stdout: Buffer; stderr: Buffer }

function safeRelative(path: string): void {
  assert(path && !path.startsWith("/") && !path.includes("\\") && !path.split("/").some(part => part === ".." || part === ""));
}

export async function memory(files: Files): Promise<FuseFileSystem> {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  for (const [path, text] of Object.entries(files)) {
    safeRelative(path);
    await mkdirFusePath(fs, `/work/${dirname(path)}`, { recursive: true });
    await writeFuseFile(fs, `/work/${path}`, Buffer.from(text));
  }
  return fs;
}

export async function snapshot(fs: FuseFileSystem, paths: readonly string[]): Promise<Snapshot> {
  const result: Snapshot = {};
  for (const path of paths) {
    safeRelative(path);
    try { result[path] = Buffer.from(await readFuseFile(fs, `/work/${path}`)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      result[path] = null;
    }
  }
  return result;
}

export function expectedFiles(files: Readonly<Record<string, string | null>>): Snapshot {
  return Object.fromEntries(Object.entries(files).map(([path, text]) => [path, text === null ? null : Buffer.from(text)]));
}

export async function virtual(tool: Tool, args: readonly string[], files: Files, input = "") {
  const fs = await memory(files);
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const command = createDiffPatchCommands().find(definition => definition.name === tool);
  assert(command);
  const result = await command.execute({
    command: tool, args, fs, cwd: "/work", env: { LANG: "C", LC_ALL: "C" },
    signal: AbortSignal.timeout(5000), stdin: toByteSource(input),
    stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
    stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
  });
  return { fs, exitCode: result.exitCode, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) };
}

export async function shell(files: Files) {
  const fs = await memory(files);
  return { fs, shell: new Shell({ fs, cwd: "/work", env: { LANG: "C", LC_ALL: "C" } }).use(diffPatchCommands()) };
}
