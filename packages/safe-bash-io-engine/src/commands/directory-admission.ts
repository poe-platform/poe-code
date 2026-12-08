import { FsError,type CommandContext,type DirectoryEntry,type FileSystem,type ReadDirectoryOptions } from "safe-bash-contracts";
import { iterateFuseDirectory } from "safe-bash-contracts/filesystem";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function readDirectory(fs: FileSystem, path: string, options: ReadDirectoryOptions = {}): Promise<DirectoryEntry[]> {
  const native = fs.fuse;
  if (!native) return fs.readdir(path, options);
  const entries: DirectoryEntry[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for await (const entry of iterateFuseDirectory(native, path, options)) {
    let name: string;
    try { name = decoder.decode(entry.name); }
    catch (cause) { throw new FsError("ENOTSUP", { syscall: "readdir", path, cause, message: "directory name cannot be represented as UTF-8" }); }
    entries.push({ name, type: entry.type });
  }
  return entries;
}

export function createDirectoryReader(maxEntries = Infinity) {
  if (maxEntries !== Infinity && (!Number.isSafeInteger(maxEntries) || maxEntries < 0)) {
    throw new RangeError("maxDirectoryEntries must be a nonnegative safe integer or Infinity");
  }
  return async (context: Pick<CommandContext, "fs" | "signal">, path: string, ordered = false): Promise<DirectoryEntry[]> => {
    context.signal.throwIfAborted();
    const entries = await readDirectory(context.fs, path, { signal: context.signal, ...(maxEntries === Infinity ? {} : { maxEntries }) });
    context.signal.throwIfAborted();
    if (entries.length > maxEntries) {
      throw new FsError("EFBIG", { syscall: "readdir", path, message: "directory entry limit exceeded" });
    }
    await yieldTurn(context.signal);
    if (ordered) {
      for (let index = 1; index < entries.length; index++) {
        if (index % 256 === 0) await yieldTurn(context.signal);
        if (entries[index - 1]!.name > entries[index]!.name) {
          return entries.slice().sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
        }
      }
    }
    return entries;
  };
}

export type DirectoryReader = ReturnType<typeof createDirectoryReader>;
