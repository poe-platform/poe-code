import { createDuCommand, type DuCommandsOptions } from "./index.js";
import type { CommandContext } from "safe-bash-contracts";
import type { FileSystem } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFileSystem, type FuseFileSystem, type FuseInode, type FuseStat } from "@poe-code/safe-fs";

export function wrapped(fs: FuseFileSystem, overrides: Partial<FuseFileSystem>): FuseFileSystem {
  return new Proxy(fs, { get(target, property) {
    const value = Object.hasOwn(overrides, property) ? Reflect.get(overrides, property) : Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

export async function seed(fs: FileSystem): Promise<void> {
  await fs.mkdir("/tree/sub", { recursive: true });
  await fs.writeFile("/tree/a", new TextEncoder().encode("abc"));
  await fs.writeFile("/tree/sub/b", new TextEncoder().encode("12345"));
}

export function metadata(base: FileSystem, transform: (stat: FuseStat, path: string) => FuseStat): FuseFileSystem {
  const fs = base.fuse!;
  const paths = new Map<FuseInode, string>([[fs.root, ""]]);
  return wrapped(fs, { async lookup(parent, name, options) {
    const entry = await fs.lookup(parent, name, options);
    const path = `${paths.get(parent)}/${new TextDecoder().decode(name)}`;
    paths.set(entry.ino, path);
    return { ...entry, attr: transform(entry.attr, path) };
  }, async getattr(ino, fh, options) {
    return transform(await fs.getattr(ino, fh, options), paths.get(ino) || "/");
  } });
}

export function trace(base: FileSystem | FuseFileSystem): { fs: FuseFileSystem; calls: { method: string; path: string; signal?: AbortSignal }[] } {
  const fs = "lookup" in base ? base : base.fuse!;
  const calls: { method: string; path: string; signal?: AbortSignal }[] = [];
  const paths = new Map<FuseInode, string>([[fs.root, ""]]);
  return { calls, fs: wrapped(fs, {
    async lookup(parent, name, options) {
      const path = `${paths.get(parent)}/${new TextDecoder().decode(name)}`;
      calls.push({ method: "lookup", path, ...(options?.signal ? { signal: options.signal } : {}) });
      const entry = await fs.lookup(parent, name, options);
      paths.set(entry.ino, path);
      return entry;
    },
    async opendir(ino, options) {
      calls.push({ method: "opendir", path: paths.get(ino) || "/", ...(options?.signal ? { signal: options.signal } : {}) });
      return fs.opendir(ino, options);
    },
  }) };
}

export async function run(args: readonly string[], options: DuCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context: CommandContext = { command: "du", args, cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!,
    signal: new AbortController().signal, stdin: { [Symbol.asyncIterator]() { return { async next(): Promise<IteratorResult<Uint8Array>> { throw new Error("stdin must remain unread"); } }; } },
    stdout: { async write(bytes) { stdout.push(new Uint8Array(bytes)); } }, stderr: { async write(bytes) { stderr.push(new Uint8Array(bytes)); } }, ...overrides };
  const result = await createDuCommand(options).execute(context);
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

