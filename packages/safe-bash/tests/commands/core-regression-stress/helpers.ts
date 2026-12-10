import { mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createStandardCommands } from "../../../src/commands/index.js";
import { createByteCommands } from "../../../src/commands/bytes/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { type ByteSource, type CommandContext } from "../../../src/contracts/index.js";

import { type Vector } from "./vectors.js";

const commands = [...createStandardCommands(), ...createByteCommands()];
export async function fixture(vector: Vector) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  for (const directory of vector.directories ?? []) await mkdirFusePath(fs, `/work/${directory}`, { recursive: true });
  for (const [name, value] of Object.entries(vector.files ?? {})) {
    const path = `/work/${name}`;
    await mkdirFusePath(fs, path.slice(0, path.lastIndexOf("/")), { recursive: true });
    await writeFuseFile(fs, path, Buffer.from(value, "base64"));
  }
  for (const [name, target] of Object.entries(vector.links ?? {})) await symlinkFusePath(fs, target, `/work/${name}`);
  return fs;
}
export async function* chunks(bytes: Uint8Array, width = 1): ByteSource {
  for (let offset = 0; offset < bytes.length; offset += width) yield bytes.subarray(offset, offset + width);
}
export async function execute(name: string, args: string[], overrides: Partial<CommandContext> = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context: CommandContext = { command: name, args, cwd: "/work", fs: (await fixture({ name, command: "wc", args: [] })), env: { LC_ALL: "C" },
    stdin: chunks(new Uint8Array()), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, ...overrides };
  const result = await commands.find(command => command.name === name)!.execute(context);
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), context };
}
export async function snapshot(fs: FuseFileSystem, directory = "/work"): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  async function walk(path: string) {
    for (const entry of await readFuseDirectory(fs, path)) {
      const child = `${path}/${Buffer.from(entry.name).toString()}`, stat = await statFusePath(fs, child, {followFinal:false});
      if (stat.type === "directory") await walk(child);
      else files[child.slice(directory.length + 1)] = stat.type === "symlink" ? `link:${await readlinkFusePath(fs, child)}` : Buffer.from(await readFuseFile(fs, child)).toString("base64");
    }
  }
  await walk(directory);
  return files;
}
