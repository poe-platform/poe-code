import { mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { dirname } from "node:path/posix";
import { Shell } from "../../../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { diffPatchCommands, type DiffPatchOptions } from "../../../../src/commands/diff-patch/index.js";
import type { ByteSource } from "../../../../src/contracts/index.js";
import type { FuseFileSystem, FuseInode, FsOptions } from "@poe-code/safe-fs/runtime-core";
import type { Fixture, Step } from "./fixtures.js";
import type { Namespace } from "./native.js";

export const root = "/fixture";
export const cwd = `${root}/work`;
export async function filesystem(files: Fixture["files"] = {}, directories: readonly string[] = []): Promise<FuseFileSystem> {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, cwd, { recursive: true });
  await writeFuseFile(fs, `${root}/boundary`, Buffer.from("fixture boundary\n"));
  for (const directory of directories) await mkdirFusePath(fs, `${cwd}/${directory}`, { recursive: true });
  for (const [path, contents] of Object.entries(files)) {
    await mkdirFusePath(fs, dirname(`${cwd}/${path}`), { recursive: true });
    await writeFuseFile(fs, `${cwd}/${path}`, Buffer.from(contents));
  }
  return fs;
}

export async function snapshot(fs: FuseFileSystem): Promise<Namespace> {
  const namespace: Namespace = { ".": { kind: "directory" } };
  assert.equal((await statFusePath(fs, root, { followFinal: false })).type, "directory", "fixture boundary directory disappeared");
  const visit = async (relative: string): Promise<void> => {
    for (const entry of (await readFuseDirectory(fs, `${root}/${relative}`)).sort((left, right) => Buffer.from(left.name).toString().localeCompare(Buffer.from(right.name).toString()))) {
      const path = relative ? `${relative}/${Buffer.from(entry.name).toString()}` : Buffer.from(entry.name).toString();
      const stat = await statFusePath(fs, `${root}/${path}`, { followFinal: false });
      if (stat.type === "directory") { namespace[path] = { kind: "directory" }; await visit(path); }
      else if (stat.type === "symlink") namespace[path] = { kind: "symlink", target: await readlinkFusePath(fs, `${root}/${path}`) };
      else namespace[path] = { kind: "file", hex: Buffer.from(await readFuseFile(fs, `${root}/${path}`)).toString("hex") };
    }
  };
  await visit("");
  return namespace;
}

export function shell(fs: FuseFileSystem, options: DiffPatchOptions = {}): Shell {
  return new Shell({ fs, cwd, limits: { maxOutputBytes: 65_536 } }).use(diffPatchCommands(options));
}

export async function execute(instance: Shell, step: Step, signal?: AbortSignal, stdin?: ByteSource) {
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  return instance.exec(["patch", ...step.args.map(arg => arg.replaceAll("@ROOT@", root))].map(quote).join(" "), {
    stdin: stdin ?? step.input.replaceAll("@ROOT@", root), ...(signal ? { signal } : {}),
  });
}

export async function contents(fs: FuseFileSystem, path: string): Promise<string> {
  return Buffer.from(await readFuseFile(fs, `${cwd}/${path}`)).toString("utf8");
}

export function requireAtomic(stderr: string): void {
  assert.doesNotMatch(stderr, /unsupported option.*atomic|unknown option.*atomic/u, "required --atomic option is missing; this is a failure, not a skip");
}

export function instrument(fs: FuseFileSystem, intercept: (path: string, options?: FsOptions) => Promise<never> | undefined): FuseFileSystem {
  const core = { ...fs };
  const paths = new Map<FuseInode, string>([[core.root, "/"]]);
  const lookup = core.lookup, open = core.open;
  core.lookup = async (parent, name, options) => {
    const entry = await lookup(parent, name, options);
    paths.set(entry.ino, `${paths.get(parent) === "/" ? "" : paths.get(parent)}/${new TextDecoder("utf-8", { ignoreBOM: true }).decode(name)}`);
    return entry;
  };
  core.open = (ino, options) => intercept(paths.get(ino)!, options) ?? open(ino, options);
  return core;
}
