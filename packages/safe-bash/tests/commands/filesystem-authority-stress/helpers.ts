import { linkFusePath, readFuseFile, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { FsError, toByteSource } from "../../../src/contracts/index.js";

import { filesystemCommands } from "../../../src/commands/filesystem.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";

export async function command(name: "cp" | "mv", args: readonly string[], filesystem: FuseFileSystem, signal = new AbortController().signal) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const fs = filesystem;
  const result = await filesystemCommands().find(definition => definition.name === name)!.execute({
    command: name, args, fs, cwd: "/", env: {}, signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

export const payload = Buffer.from([0, 255, 195, 169, 10, 13, 0, 42]);
export const previous = Buffer.from("previous destination\n");

export async function bytes(fs: FuseFileSystem, path: string): Promise<Buffer | null> {
  try { return Buffer.from(await readFuseFile(fs, path)); }
  catch (error) { if (error instanceof FsError && error.code === "ENOENT") return null; throw error; }
}

export async function unchanged(fs: FuseFileSystem): Promise<void> {
  assert.deepEqual(await bytes(fs, "/source"), payload);
  assert.deepEqual(await bytes(fs, "/target"), previous);
}

export async function provider(options: { alias?: boolean; target?: boolean; comparison?: "actual" | "absent" | "unknown" } = {}) {
  const base = createMemoryFuseFileSystem();
  await writeFuseFile(base, "/source", payload);
  if (options.alias) await linkFusePath(base, "/source", "/target");
  else if (options.target !== false) await writeFuseFile(base, "/target", previous);
  const fs = { ...base }, events: string[] = [];
  const compare = fs.sameInode!, open = fs.open;
  if (options.comparison === "absent") delete fs.sameInode;
  else fs.sameInode = async (...args) => {
    events.push("compare");
    return options.comparison === "unknown" ? undefined : compare(...args);
  };
  fs.rename = async () => { events.push("rename:EXDEV"); throw new FsError("EXDEV"); };
  fs.open = async (...args) => { if (args[1]?.access !== "read") events.push("open:write"); return open(...args); };
  for (const method of ["publish", "publishSymlink", "create", "write", "unlink", "symlink", "setattr"] as const) {
    const original = fs[method]!;
    Object.assign(fs, { [method]: (...args: never[]) => { events.push(method); return Reflect.apply(original, fs, args); } });
  }
  return { base, fs, events };
}

export function effects(events: readonly string[]): string[] {
  return events.filter(event => event !== "compare" && event !== "rename:EXDEV");
}
