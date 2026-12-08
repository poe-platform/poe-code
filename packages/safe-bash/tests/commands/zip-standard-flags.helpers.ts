import assert from "node:assert/strict";
import { createMemoryFileSystem } from "../../src/fs/memory/index.js";
import { CommandRegistry, toByteSource, type CommandContext } from "../../src/contracts/index.js";
import type { FileSystem, FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { settings, type ArchiveCommandsOptions } from "../../src/commands/archive/internal.js";
import { makeZipEntry, writeZipArchive, type ZipEntry } from "../../src/commands/archive/zip-format.js";
import { descriptorFileSystem } from "../../src/shell/descriptor-filesystem.js";
import { createZipCommand } from "../../src/commands/archive/zip.js";
import { createUnzipCommand } from "../../src/commands/archive/unzip.js";

export const binary = Buffer.from([0, 255, 128, 13, 10, 65]);
export const compressed = Buffer.from("binary\0payload\r\n".repeat(128));
export const modified = new Date("2024-01-02T03:04:06Z");
export const members = [
  { name: "folder/", body: Buffer.alloc(0) },
  { name: "binary", body: binary },
  { name: "folder/data", body: compressed },
  { name: "empty", body: Buffer.alloc(0) },
  { name: "link", body: Buffer.from("../binary"), symlink: true },
];

export async function archiveBytes(input = members, change?: (entries: ZipEntry[]) => void) {
  const signal = new AbortController().signal;
  const limits = settings({});
  const entries = await Promise.all(input.map(member => makeZipEntry(member.name, member.body, {
    modified, mode: member.symlink ? 0o120777 : member.name.endsWith("/") ? 0o40755 : 0o100644,
    directory: member.name.endsWith("/"), symlink: member.symlink ?? false,
  }, limits, signal)));
  change?.(entries);
  return writeZipArchive({ entries, comment: Buffer.from("archive comment\n") }, limits, signal);
}

export async function fixture(bytes?: Uint8Array) {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/work/folder", { recursive: true });
  await fs.writeFile("/work/binary", binary);
  await fs.writeFile("/work/folder/data", compressed);
  await fs.writeFile("/work/sample.zip", bytes ?? await archiveBytes());
  return fs;
}

export async function execute(command: "zip" | "unzip", fs: FileSystem | FuseFileSystem, args: readonly string[], options: ArchiveCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const context: CommandContext = {
    command, args, fs: "fuse" in fs ? fs.fuse! : fs as FuseFileSystem, cwd: "/work", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(chunk) { stdout.push(Uint8Array.from(chunk)); } },
    stderr: { async write(chunk) { stderr.push(Uint8Array.from(chunk)); } }, ...overrides,
  };
  const registry = new CommandRegistry([createUnzipCommand(options)]);
  const registeredContext: CommandContext = { ...context, invoke: context.invoke ?? (async (name, args, invocation = {}) => {
    const definition = registry.get(name);
    if (!definition) return { exitCode: 127 };
    const { argumentValues: ignoredValues, ...base } = context;
    const child = { ...base, ...invocation, signal: invocation.signal ?? context.signal, command: name, args };
    const cleanupFailures: unknown[] = [];
    const descriptors = descriptorFileSystem(context.fs, child, settings(options).maxArchiveBytes, () => { throw new Error("input byte limit"); }, cleanupFailures);
    try { return await definition.execute({ ...child, fs: descriptors }); } finally { await descriptors.destroy(); assert.deepEqual(cleanupFailures, []); }
  }) };
  const definition = command === "zip" ? createZipCommand(options) : createUnzipCommand(options);
  const result = await definition.execute(registeredContext);
  return { exitCode: result.exitCode, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

export function readOnlyArchive(fs: FileSystem) {
  const calls: { method: string; path: unknown }[] = [];
  const core = fs.fuse!;
  const readable = new Set(["lookup", "forget", "access", "getattr", "getpath", "open", "fileInfo", "seekEnd", "probeRead", "read", "release", "destroy"]);
  const paths = new Map([[core.root, "/"]]);
  const view = new Proxy(core, { get(target, property) {
    const value: unknown = Reflect.get(target, property);
    if (typeof value !== "function") return value;
    return async (...args: unknown[]) => {
      const path = property === "lookup"
        ? `${paths.get(args[0] as typeof core.root) === "/" ? "" : paths.get(args[0] as typeof core.root)}/${new TextDecoder().decode(args[1] as Uint8Array)}`
        : paths.get(args[0] as typeof core.root);
      calls.push({ method: String(property), path });
      if (!readable.has(String(property))) throw new Error(`forbidden filesystem operation: ${String(property)}`);
      const result = await Reflect.apply(value, target, args);
      if (property === "lookup") { paths.set(result.ino, path!); return { ...result, attr: { ...result.attr, anonymousFiles: false } }; }
      if (property === "getattr") return { ...result, anonymousFiles: false };
      return result;
    };
  } });
  return { fs: view, calls };
}
