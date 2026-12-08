import { createDuCommand, duCommands, type DuCommandsOptions } from "../../../src/commands/du/index.js";
import type { CommandContext } from "../../../src/contracts/index.js";
import type { FuseStat, FuseFileSystem, FuseInode, FileSystem } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/index.js";

export function wrapped<FS extends FileSystem | FuseFileSystem>(fs: FS, overrides: Partial<FS>): FS {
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

export function trace(base: FileSystem | FuseFileSystem): { fs: FuseFileSystem; operations: string[]; calls: { method: string; path: string; signal?: AbortSignal }[] } {
  const fs = "getattr" in base ? base : base.fuse!;
  const calls: { method: string; path: string; signal?: AbortSignal }[] = [];
  const paths = new Map<FuseInode, string>([[fs.root, ""]]);
  const operations: string[] = [];
  const view = wrapped(fs, {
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
  });
  return { calls, operations, fs: new Proxy(view, { get(target, property) {
    const value = Reflect.get(target, property);
    if (typeof value !== "function") return value;
    return (...args: unknown[]) => {
      operations.push(String(property));
      if (!["access", "lookup", "getattr", "getpath", "forget", "opendir", "readdir", "releasedir", "sameInode", "destroy"].includes(String(property))) {
        throw new Error(`forbidden filesystem operation: ${String(property)}`);
      }
      return Reflect.apply(value, target, args);
    };
  } }) };
}

export async function run(args: readonly string[], options: DuCommandsOptions = {}, overrides: Omit<Partial<CommandContext>, "fs"> & { fs?: FileSystem | FuseFileSystem } = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const { fs = createMemoryFileSystem(), ...contextOverrides } = overrides;
  const context: CommandContext = { command: "du", args, cwd: "/", env: {}, fs: "getattr" in fs ? fs : fs.fuse!,
    signal: new AbortController().signal, stdin: (async function* () { throw new Error("stdin must remain unread"); })(),
    stdout: { async write(bytes) { stdout.push(new Uint8Array(bytes)); } }, stderr: { async write(bytes) { stderr.push(new Uint8Array(bytes)); } }, ...contextOverrides };
  const result = await createDuCommand(options).execute(context);
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

export function quote(value: string): string { return `'${value.replaceAll("'", "'\\''")}'`; }

export async function shellRun(fs: FileSystem | FuseFileSystem, args: readonly string[], env: Record<string, string> = {}, options: DuCommandsOptions = {}) {
  const shell = new Shell({ fs: "getattr" in fs ? fs : fs.fuse!, env }).use(duCommands(options));
  try { return await shell.exec(`du ${args.map(quote).join(" ")}`); }
  finally { await shell.dispose(); }
}
