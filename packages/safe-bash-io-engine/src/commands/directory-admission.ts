import type { FusePath, FuseDirectoryEntry } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { compareBytes } from "safe-bash-byte-engine";
import { FsError,type CommandContext,type DirectoryEntry,type FuseFileSystem,type ReadDirectoryOptions } from "safe-bash-contracts";
import { iterateFuseDirectory } from "safe-bash-contracts/filesystem";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function readDirectory(fs: FuseFileSystem, path: string, options: ReadDirectoryOptions = {}): Promise<DirectoryEntry[]> {
  const entries: DirectoryEntry[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for await (const entry of iterateFuseDirectory(fs, path, options)) {
    let name: string;
    try { name = decoder.decode(entry.name); }
    catch (cause) { throw new FsError("ENOTSUP", { syscall: "readdir", path, cause, message: "directory name cannot be represented as UTF-8" }); }
    entries.push({ name, type: entry.type });
  }
  return entries;
}

export function createByteDirectoryReader(maxEntries = Infinity) {
  if (maxEntries !== Infinity && (!Number.isSafeInteger(maxEntries) || maxEntries < 0)) {
    throw new RangeError("maxDirectoryEntries must be a nonnegative safe integer or Infinity");
  }
  return async (context: Pick<CommandContext, "fs" | "signal">, path: FusePath, ordered = false): Promise<FuseDirectoryEntry[]> => {
    context.signal.throwIfAborted();
    const entries = await readFuseDirectory(context.fs, path, { signal: context.signal, ...(maxEntries === Infinity ? {} : { maxEntries }) });
    context.signal.throwIfAborted();
    await yieldTurn(context.signal);
    if (ordered) {
      for (let index = 1; index < entries.length; index++) {
        if (index % 256 === 0) await yieldTurn(context.signal);
        if (compareBytes(entries[index - 1]!.name, entries[index]!.name) > 0) {
          return entries.sort((left, right) => compareBytes(left.name, right.name));
        }
      }
    }
    return entries;
  };
}

export function createDirectoryReader(maxEntries = Infinity) {
  const read = createByteDirectoryReader(maxEntries);
  return async (context: Pick<CommandContext, "fs" | "signal">, path: string, ordered = false): Promise<DirectoryEntry[]> => {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const entries: DirectoryEntry[] = [];
    for (const entry of await read(context, path)) {
      if (entries.length % 256 === 0) await yieldTurn(context.signal);
      try { entries.push({ name: decoder.decode(entry.name), type: entry.type }); }
      catch (cause) { throw new FsError("ENOTSUP", { syscall: "readdir", path, cause, message: "directory name cannot be represented as UTF-8" }); }
    }
    if (ordered) entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
    return entries;
  };
}

export type DirectoryReader = ReturnType<typeof createDirectoryReader>;
export type ByteDirectoryReader = ReturnType<typeof createByteDirectoryReader>;
