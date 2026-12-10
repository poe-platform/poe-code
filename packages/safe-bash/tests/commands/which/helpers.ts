import { mkdirFusePath, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { createWhichCommand, type WhichCommandsOptions } from "../../../src/commands/which/index.js";
import { ACCESS_MODES, type CommandContext } from "../../../src/contracts/index.js";
import type { FuseFileSystem, FuseInode } from "@poe-code/safe-fs/contracts";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";

export async function controlled() {
  const memory = await seed();
  for (const directory of ["/v/rel", "/rel", "/空"]) await mkdirFusePath(memory, directory);
  for (const path of ["/p", "/雪", "/空/p", "/rel/p", "/v/rel/p", "/😀", "/�", "/a/雪", "/a/😀", "/a/�", "/a/-"]) {
    await writeFuseFile(memory, path, new Uint8Array());
    await setattrFusePath(memory, path, {mode:0o700});
  }
  const core = memory;
  const paths = new Map<FuseInode, string>([[core.root, ""]]);
  const calls: string[] = [];
  const fs: FuseFileSystem = { ...core,
    async lookup(...args) {
      const entry = await core.lookup(...args);
      const path = `${paths.get(args[0])}/${new TextDecoder().decode(args[1])}`;
      paths.set(entry.ino, path);
      if (entry.attr.type === "file") calls.push(`lookup ${path}`);
      return entry;
    },
    async access(inode, mode, options) {
      assert.equal(mode, ACCESS_MODES.X_OK);
      assert.ok(options?.signal);
      calls.push(`access ${paths.get(inode)}`);
      return core.access!(inode, mode, options);
    },
  };
  return { fs, calls, paths, memory };
}

export function context(args: readonly string[], overrides: Partial<CommandContext> = {}) {
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const invocation: CommandContext = {
    command: "which", args, cwd: "/v", env: { PATH: "/a:/b" },
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    get stdin(): never { throw new Error("forbidden stdin property"); },
    get stdinIsDefault(): never { throw new Error("forbidden stdin provenance"); },
    invoke() { throw new Error("forbidden invoke"); },
    registerCleanup() { throw new Error("forbidden cleanup enrollment"); },
    stdout: { async write(bytes) { stdout.push(bytes); }, get ownedOutput(): never { throw new Error("forbidden stdout enrollment"); } },
    stderr: { async write(bytes) { stderr.push(bytes); }, get ownedOutput(): never { throw new Error("forbidden stderr enrollment"); } },
  };
  Object.defineProperties(invocation, Object.getOwnPropertyDescriptors(overrides));
  return { invocation, stdout, stderr };
}

export async function run(args: readonly string[], options: WhichCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  const capture = context(args, overrides);
  const result = await createWhichCommand(options).execute(capture.invocation);
  return {
    ...result,
    stdout: Buffer.concat(capture.stdout).toString("utf8"),
    stderr: Buffer.concat(capture.stderr).toString("utf8"),
    chunks: capture.stdout,
    diagnostics: capture.stderr,
  };
}

export async function seed() {
  const fs = createMemoryFuseFileSystem();
  for (const directory of ["/v", "/a", "/b"]) await mkdirFusePath(fs, directory);
  for (const path of ["/a/p", "/b/p", "/v/p", "/v/-", "/v/-a", "/v/--", "/v/雪", "/v/😀"]) {
    await writeFuseFile(fs, path, new Uint8Array([255, 0, 128]));
    await setattrFusePath(fs, path, {mode:0o700});
  }
  return fs;
}

export function deferred<Value>() {
  let resolve!: (value: Value | PromiseLike<Value>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<Value>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}

export async function rejectsExactly(action: () => unknown, reason: unknown): Promise<void> {
  let rejected = false;
  try { await action(); }
  catch (error) { rejected = true; assert.equal(error, reason); }
  assert.ok(rejected, "must reject, including undefined/null/false reasons");
}
