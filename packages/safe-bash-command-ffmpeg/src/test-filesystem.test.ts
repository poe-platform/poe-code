import { createMemoryFuseFileSystem, mkdirFusePath, symlinkFusePath, writeFuseFile, setattrFusePath, statFusePath, readFuseDirectory, readFuseFile, type FuseFileSystem } from "@poe-code/safe-fs";
import type { CommandContext, CommandDefinition } from "safe-bash-contracts/command";
import type { Volume } from "memfs";

/** Keep media fixtures and synchronous evaluator assertions in memfs, while
 * commands execute against the production inode filesystem. */
export async function executeWithVolume(command: CommandDefinition, context: Omit<CommandContext, "fs">, volume: Volume, configure?: (memory: FuseFileSystem) => FuseFileSystem) {
  const memory = createMemoryFuseFileSystem();
  const seed = async (path: string): Promise<void> => {
    const stat = volume.lstatSync(path);
    if (stat.isDirectory()) {
      if (path !== "/") await mkdirFusePath(memory, path, { recursive: true });
      for (const name of volume.readdirSync(path)) await seed(`${path === "/" ? "" : path}/${String(name)}`);
    } else if (stat.isSymbolicLink()) {
      await symlinkFusePath(memory, String(volume.readlinkSync(path)), path);
    } else {
      await writeFuseFile(memory, path, volume.readFileSync(path) as Uint8Array);
    }
    await setattrFusePath(memory, path, { mode: Number(stat.mode) & 0o7777, atimeNs: BigInt(Math.trunc(Number(stat.atimeMs))) * 1000000n, mtimeNs: BigInt(Math.trunc(Number(stat.mtimeMs))) * 1000000n });
  };
  await seed("/");
  const copy = async (path: string): Promise<void> => {
    const stat = await statFusePath(memory, path, { followFinal: false });
    if (stat.type === "directory") {
      volume.mkdirSync(path, { recursive: true });
      const entries = await readFuseDirectory(memory, path);
      for (const name of volume.readdirSync(path)) {
        if (!entries.some(entry => new TextDecoder("utf-8", { ignoreBOM: true }).decode(entry.name) === String(name))) volume.rmSync(`${path === "/" ? "" : path}/${String(name)}`, { recursive: true });
      }
      for (const entry of await readFuseDirectory(memory, path)) await copy(`${path === "/" ? "" : path}/${new TextDecoder("utf-8", { ignoreBOM: true }).decode(entry.name)}`);
    } else if (stat.type === "file") {
      volume.writeFileSync(path, await readFuseFile(memory, path));
    }
  };
  try { return await command.execute({ ...context, fs: configure?.(memory) ?? memory }); }
  finally { try { await copy("/"); } finally { await memory.destroy(); } }
}

export async function executeWithFiles(command: CommandDefinition, context: Omit<CommandContext, "fs">, files: Map<string, Uint8Array>, configure?: (memory: FuseFileSystem) => FuseFileSystem) {
  const memory = createMemoryFuseFileSystem();
  for (const [path, bytes] of files) {
    await mkdirFusePath(memory, path.slice(0, path.lastIndexOf("/")) || "/", { recursive: true });
    await writeFuseFile(memory, path, bytes);
  }
  const snapshot = async (path: string): Promise<void> => {
    for (const entry of await readFuseDirectory(memory, path)) {
      const child = `${path === "/" ? "" : path}/${new TextDecoder("utf-8", { ignoreBOM: true }).decode(entry.name)}`;
      if (entry.type === "directory") await snapshot(child);
      else if (entry.type === "file") files.set(child, await readFuseFile(memory, child));
    }
  };
  try { return await command.execute({ ...context, fs: configure?.(memory) ?? memory }); }
  finally { try { files.clear(); await snapshot("/"); } finally { await memory.destroy(); } }
}

/** Observe native operations without replacing the filesystem implementation. */
export function observeFiles(memory: FuseFileSystem, hooks: {
  open?: (path: string) => void;
  read?: (path: string, bytes: Uint8Array) => Uint8Array;
  create?: (path: string) => void;
  write?: (path: string, bytes: Uint8Array) => void;
  rename?: (from: string, to: string) => void;
}): FuseFileSystem {
  const core = memory;
  const paths = new Map([[core.root, "/"]]);
  const child = (parent: Parameters<FuseFileSystem["lookup"]>[0], name: Uint8Array) => `${paths.get(parent) === "/" ? "" : paths.get(parent)}/${new TextDecoder("utf-8", { ignoreBOM: true }).decode(name)}`;
  return new Proxy(core, { get(target, property) {
    if (property === "lookup") return async (...args: Parameters<FuseFileSystem["lookup"]>) => {
      const entry = await core.lookup(...args); paths.set(entry.ino, child(args[0], args[1])); return entry;
    };
    if (property === "create") return async (...args: Parameters<NonNullable<FuseFileSystem["create"]>>) => {
      const path = child(args[0], args[1]); hooks.create?.(path);
      const result = await core.create!(...args); paths.set(result.ino, path); return result;
    };
    if (property === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => {
      hooks.open?.(paths.get(args[0])!);
      if (args[1]?.access && args[1].access !== "read") hooks.create?.(paths.get(args[0])!);
      return core.open(...args);
    };
    if (property === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
      const bytes = await core.read(...args); return bytes.length ? hooks.read?.(paths.get(args[0])!, bytes) ?? bytes : bytes;
    };
    if (property === "flush") return async (...args: Parameters<NonNullable<FuseFileSystem["flush"]>>) => {
      await core.flush?.(...args); const path = paths.get(args[0])!;
      hooks.write?.(path, await readFuseFile(memory, path));
    };
    if (property === "rename") return async (...args: Parameters<NonNullable<FuseFileSystem["rename"]>>) => {
      const from = child(args[0], args[1]), to = child(args[2], args[3]);
      await core.rename!(...args); hooks.rename?.(from, to);
    };
    const value: unknown = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}
