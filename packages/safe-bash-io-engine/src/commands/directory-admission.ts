import type { FusePath, FuseDirectoryEntry } from "@poe-code/safe-fs";
import { compareBytes } from "safe-bash-byte-engine";
import { FsError, type CommandContext, type DirectoryEntry, type FuseFileSystem, type ReadDirectoryOptions } from "safe-bash-contracts";
import { iterateFuseDirectory } from "safe-bash-contracts/filesystem";
import { yieldTurn } from "safe-bash-contracts/yield";

type DirectoryOptions = ReadDirectoryOptions & Pick<CommandContext, "memoryBudget" | "checkBudget">;
type DirectoryContext = Pick<CommandContext, "fs" | "signal" | "memoryBudget" | "checkBudget">;

/** Dispose after the last use, including recursive consumers and early returns. */
async function collectDirectory<T>(fs: FuseFileSystem, path: FusePath, options: DirectoryOptions,
  nameBytes: number, convert: (entry: FuseDirectoryEntry) => T, compare?: (left: T, right: T) => number): Promise<T[] & Disposable> {
  options.signal?.throwIfAborted();
  options.checkBudget?.();
  const entries: T[] = [];
  const releases: (() => void)[] = [];
  const listing = Object.defineProperty(entries, Symbol.dispose, { value() {
    entries.length = 0;
    for (const release of releases) release();
    releases.length = 0;
  } }) as T[] & Disposable;
  try {
    for await (const entry of iterateFuseDirectory(fs, path, options)) {
      options.signal?.throwIfAborted();
      options.checkBudget?.();
      // Entry/string headers, array capacity and release bookkeeping, plus the
      // retained name. Decoding also overlaps the raw bytes with UTF-16 storage.
      const release = options.memoryBudget?.reserve(128 + nameBytes * entry.name.byteLength);
      if (release) releases.push(release);
      entries.push(convert(entry));
      if (entries.length % 256 === 0) await yieldTurn(options.signal);
    }
    await yieldTurn(options.signal);
    options.signal?.throwIfAborted();
    options.checkBudget?.();
    if (compare) await orderEntries(entries, options, compare);
    return listing;
  } catch (error) {
    listing[Symbol.dispose]();
    throw error;
  }
}

export async function readDirectory(fs: FuseFileSystem, path: string, options: DirectoryOptions = {}, ordered = false): Promise<DirectoryEntry[] & Disposable> {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  return collectDirectory(fs, path, options, 3, entry => {
    let name: string;
    try { name = decoder.decode(entry.name); }
    catch (cause) { throw new FsError("ENOTSUP", { syscall: "readdir", path, cause, message: "directory name cannot be represented as UTF-8" }); }
    return { name, type: entry.type };
  }, ordered ? (left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0 : undefined);
}

function validateLimit(maxEntries: number): void {
  if (maxEntries !== Infinity && (!Number.isSafeInteger(maxEntries) || maxEntries < 0)) {
    throw new RangeError("maxDirectoryEntries must be a nonnegative safe integer or Infinity");
  }
}

async function orderEntries<T>(listing: T[], options: DirectoryOptions, compare: (left: T, right: T) => number): Promise<void> {
  let work = 0;
  let sorted = true;
  for (let index = 1; index < listing.length; index++) {
    if (++work % 256 === 0) await yieldTurn(options.signal);
    options.signal?.throwIfAborted();
    options.checkBudget?.();
    if (compare(listing[index - 1]!, listing[index]!) > 0) { sorted = false; break; }
  }
  if (sorted) return;

  // Stable bottom-up merges bound comparison work and yield during moves too.
  const release = options.memoryBudget?.reserve(16 * listing.length);
  try {
    let entries = listing;
    let target = new Array<T>(entries.length);
    for (let width = 1; width < entries.length; width *= 2) {
      for (let start = 0; start < entries.length; start += width * 2) {
        const middle = Math.min(start + width, entries.length);
        const end = Math.min(start + width * 2, entries.length);
        let left = start, right = middle;
        for (let index = start; index < end; index++) {
          if (++work % 256 === 0) await yieldTurn(options.signal);
          options.signal?.throwIfAborted();
          options.checkBudget?.();
          target[index] = left < middle && (right === end || compare(entries[left]!, entries[right]!) <= 0)
            ? entries[left++]! : entries[right++]!;
        }
      }
      [entries, target] = [target, entries];
    }
    // Keep the original listing's disposal and reservation ownership.
    if (entries !== listing) for (let index = 0; index < listing.length; index++) {
      if (++work % 256 === 0) await yieldTurn(options.signal);
      options.signal?.throwIfAborted();
      options.checkBudget?.();
      listing[index] = entries[index]!;
    }
  } finally { release?.(); }
}

export function createByteDirectoryReader(maxEntries = Infinity) {
  validateLimit(maxEntries);
  return async ({ fs, ...options }: DirectoryContext, path: FusePath, ordered = false): Promise<FuseDirectoryEntry[] & Disposable> => {
    return collectDirectory(fs, path, { ...options, ...(maxEntries === Infinity ? {} : { maxEntries }) }, 1,
      entry => entry, ordered ? (left, right) => compareBytes(left.name, right.name) : undefined);
  };
}

export function createDirectoryReader(maxEntries = Infinity) {
  validateLimit(maxEntries);
  return async ({ fs, ...options }: DirectoryContext, path: string, ordered = false): Promise<DirectoryEntry[] & Disposable> => {
    return readDirectory(fs, path, { ...options, ...(maxEntries === Infinity ? {} : { maxEntries }) }, ordered);
  };
}

export type DirectoryReader = ReturnType<typeof createDirectoryReader>;
export type ByteDirectoryReader = ReturnType<typeof createByteDirectoryReader>;
