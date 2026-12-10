import { mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, type FuseEntry, type FuseFileSystem, type FuseInode, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { posix } from "node:path";
import { setImmediate } from "node:timers/promises";
import { toByteSource, type ByteSink, type ByteSource, type FsOptions } from "../../../../src/contracts/index.js";

import { createMemoryFuseFileSystem, type MemoryFileSystemOptions } from "../../../../src/fs/memory/index.js";
import { createDiffPatchCommands, type DiffPatchOptions } from "../../../../src/commands/diff-patch/index.js";

export const cwd = "/sandbox/work";
export const bytes = (text: string): Uint8Array => Buffer.from(text);
export const replacement = (name = "target", next = "new"): string => `--- ${name}\n+++ ${name}\n@@ -1 +1 @@\n-old\n+${next}\n`;
export const creation = (name: string): string => `--- /dev/null\n+++ ${name}\n@@ -0,0 +1 @@\n+created\n`;
export const deletion = (name: string): string => `--- ${name}\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n`;

export async function memory(files: Readonly<Record<string, string | Uint8Array>> = { target: "old\n" }, options: MemoryFileSystemOptions = {}): Promise<ReturnType<typeof createMemoryFuseFileSystem>> {
  const backing = createMemoryFuseFileSystem(options);
  await mkdirFusePath(backing, cwd, { recursive: true });
  for (const [name, data] of Object.entries(files)) {
    assert(name && !name.startsWith("/") && !name.split("/").includes(".."));
    const path = `${cwd}/${name}`;
    await mkdirFusePath(backing, posix.dirname(path), { recursive: true });
    await writeFuseFile(backing, path, typeof data === "string" ? bytes(data) : data);
  }
  return backing;
}

export async function snapshot(backing: ReturnType<typeof createMemoryFuseFileSystem>): Promise<unknown[]> {
  const entries: unknown[] = [];
  const visit = async (path: string): Promise<void> => {
    const stat = await statFusePath(backing, path, {followFinal:false});
    const identity = { path, type: stat.type, mode: stat.mode!, ino: stat.ino, dev: stat.dev, nlink: stat.nlink };
    if (stat.type === "directory") {
      entries.push(identity);
      for (const entry of (await readFuseDirectory(backing, path)).sort((left, right) => Buffer.from(left.name).toString().localeCompare(Buffer.from(right.name).toString()))) {
        await visit(`${path === "/" ? "" : path}/${Buffer.from(entry.name).toString()}`);
      }
    } else if (stat.type === "symlink") entries.push({ ...identity, link: await readlinkFusePath(backing, path) });
    else entries.push({ ...identity, data: Buffer.from(await readFuseFile(backing, path)).toString("hex") });
  };
  await visit("/");
  return entries;
}

export interface Operation {
  readonly method: keyof FuseFileSystem;
  readonly path: string;
  readonly destination?: string;
  readonly flag?: string;
  readonly signal: AbortSignal | undefined;
}

export interface Hooks {
  readonly before?: (operation: Operation) => void | Promise<void>;
  readonly after?: (operation: Operation) => void | Promise<void>;
}

export function instrument(backing: ReturnType<typeof createMemoryFuseFileSystem>, hooks: Hooks = {}) {
  const calls: Operation[] = [];
  async function perform<Result>(method: Operation["method"], path: string, options: FsOptions | undefined, action: () => Promise<Result>): Promise<Result> {
    const operation = { method, path, signal: options?.signal };
    calls.push(operation);
    await hooks.before?.(operation);
    const result = await action();
    await hooks.after?.(operation);
    return result;
  }
  const fs = { ...backing };
  const core = fs;
  const paths = new Map<FuseInode, string>([[core.root, "/"]]);
  const named = new Set(["lookup", "create", "mkdir", "unlink", "rmdir", "removeTree", "publish", "symlink", "publishSymlink"]);
  const childPath = (parent: FuseInode, name: Uint8Array) => `${paths.get(parent) === "/" ? "" : paths.get(parent)}/${new TextDecoder("utf-8", { ignoreBOM: true }).decode(name)}`;
  for (const method of Object.keys(core) as (keyof FuseFileSystem)[]) {
    const original = core[method];
    if (typeof original !== "function" || method === "destroy") continue;
    Reflect.set(core, method, (...args: unknown[]) => {
      const path = named.has(method) ? childPath(args[0] as FuseInode, args[1] as Uint8Array) : paths.get(args[0] as FuseInode) ?? "/";
      const options = args.at(-1) as FsOptions | undefined;
      return perform(method, path, options, async () => {
        const result: unknown = await Reflect.apply(original, core, args);
        if (result && typeof result === "object" && "ino" in result) paths.set((result as FuseEntry).ino, method === "createAnonymous" ? "<anonymous>" : path);
        return result;
      });
    });
  }
  const mutations = () => calls.filter(call => call.path !== "<anonymous>" && ["write", "append", "mkdir", "unlink", "rmdir", "rename", "publish", "setattr"].includes(call.method));
  return { fs, calls, mutations };
}

interface Invocation {
  readonly args?: readonly string[];
  readonly input?: string | Uint8Array | ByteSource;
  readonly signal?: AbortSignal;
  readonly options?: DiffPatchOptions;
  readonly stdout?: ByteSink;
  readonly stderr?: ByteSink;
  readonly cwd?: string;
}

export async function invoke(fs: FuseFileSystem, tool: "diff" | "patch", invocation: Invocation = {}) {
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const command = createDiffPatchCommands(invocation.options).find(item => item.name === tool);
  assert(command);
  const input = invocation.input ?? "";
  const result = await command.execute({
    command: tool, args: invocation.args ?? [], fs: fs, cwd: invocation.cwd ?? cwd, env: {},
    signal: invocation.signal ?? new AbortController().signal,
    stdin: typeof input === "string" || input instanceof Uint8Array ? toByteSource(input) : input,
    stdout: invocation.stdout ?? { async write(chunk) { stdout.push(chunk.slice()); } },
    stderr: invocation.stderr ?? { async write(chunk) { stderr.push(chunk.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

export async function assertBytes(backing: ReturnType<typeof createMemoryFuseFileSystem>, name: string, expected: string | Uint8Array): Promise<void> {
  assert.deepEqual(Buffer.from(await readFuseFile(backing, `${cwd}/${name}`)), Buffer.from(typeof expected === "string" ? bytes(expected) : expected));
}

export function deferred<Result>() {
  let resolve!: (result: Result | PromiseLike<Result>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<Result>((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

export async function drain(): Promise<void> {
  await setImmediate();
  await setImmediate();
}
