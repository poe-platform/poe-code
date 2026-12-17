import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { FsError, type ByteSource, type CommandContext, type FuseFileSystem, type FuseInode } from "safe-bash-contracts";
import { joinPath, pathOf } from "safe-bash-contracts/path";
import { resolveFusePath, writeFuseFile, mkdirFusePath, symlinkFusePath, scopeFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { collect, input } from "safe-bash-io-engine/internal";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { gunzipMembers } from "./gunzip.js";
import { DecodedBudget, type CompressionCommandOptions } from "./stream.js";

export interface GzipHelperOptions extends CompressionCommandOptions { readonly replace?: boolean; }

type InputDecoding = (name: string) => "raw" | "strict" | "auto";

/** One invocation budget, including plain files and all gzip members. */
export function decodedInput(context: CommandContext, options: CompressionCommandOptions, select?: InputDecoding, fallbackSuffixes: readonly string[] = []) {
  const limit = options.maxDecodedBytes;
  if (limit !== undefined && limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 0)) {
    throw new RangeError("maxDecodedBytes must be a nonnegative safe integer or Infinity");
  }
  const budget = new DecodedBudget(limit);
  return async function* (name: string): ByteSource {
    let warned = false;
    const mode = select?.(name) ?? "auto";
    let sourceName = name;
    if (name !== "-" && fallbackSuffixes.length) {
      let missing: FsError | undefined;
      for (const suffix of ["", ...fallbackSuffixes]) {
        context.signal.throwIfAborted();
        let entry;
        try {
          entry = await resolveFusePath(context.fs, pathOf(context, name + suffix), { followFinal: true, signal: context.signal });
        } catch (error) {
          context.signal.throwIfAborted();
          if (!(error instanceof FsError) || error.code !== "ENOENT") throw error;
          missing ??= error;
          continue;
        }
        await entry.forget();
        sourceName = name + suffix;
        missing = undefined;
        break;
      }
      if (missing) throw missing;
    }
    const source = input(context, sourceName);
    const bytes = mode === "raw" ? source : gunzipMembers(source, context.signal, mode !== "strict", () => { warned = true; });
    for await (const chunk of bytes) {
      budget.admit(chunk.byteLength);
      yield chunk;
    }
    if (warned) throw new PublicDiagnostic(`${name}: decompression OK, trailing garbage ignored`);
  };
}

/** Read-only decoded files for utilities that need seekable inputs (cmp/diff/pagers). */
export function decodedContext(context: CommandContext, options: CompressionCommandOptions, select?: InputDecoding, followFinal: (name: string) => boolean = () => true): CommandContext {
  const memory = createMemoryFuseFileSystem();
  const decode = decodedInput(context, options, select);
  const loaded = new Map<string, Promise<void>>();
  const paths = new Map<FuseInode, string>([[memory.root, "/"]]);
  const sourceFs = scopeFuseFileSystem(context.fs, () => {}, context.signal);
  const directories = new Map<import("@poe-code/safe-fs").FuseDirectoryHandle, { ino: FuseInode; source: import("@poe-code/safe-fs").ResolvedFusePath }>();
  let closing: Promise<void> | undefined;
  const destroy = () => closing ??= (async () => {
    const outcomes = await Promise.allSettled([memory.destroy(), sourceFs.destroy()]);
    const failure = outcomes.find(outcome => outcome.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  })();
  context.registerCleanup?.(destroy);
  const load = (path: string): Promise<void> => {
    let pending = loaded.get(path);
    if (!pending) {
      pending = (async () => {
        // Decoded operands are regular files; only raw operands can retain links.
        const source = await resolveFusePath(sourceFs, path, { followFinal: followFinal(path) || select?.(path) !== "raw", signal: context.signal });
        try {
          if (source.attr.type === "symlink") {
            const target = await sourceFs.readlink(source.ino, { signal: context.signal });
            await symlinkFusePath(memory, target, path, { signal: context.signal });
          } else if (source.attr.type === "directory") await mkdirFusePath(memory, path, { signal: context.signal });
          else {
            const bytes = await collect(decode(path), context.signal);
            await writeFuseFile(memory, path, bytes, { signal: context.signal });
          }
        } finally { await source.forget(); }
      })();
      loaded.set(path, pending);
    }
    return pending;
  };
  const fs: FuseFileSystem = {
    ...memory,
    destroy,
    async opendir(ino, settings) {
      const path = paths.get(ino);
      if (path === undefined) throw new Error("Decoded directory has no source");
      const source = await resolveFusePath(sourceFs, path, { ...settings, signal: context.signal });
      try {
        const handle = await sourceFs.opendir(source.ino, settings);
        directories.set(handle, { ino, source });
        return handle;
      } catch (error) { await source.forget(); throw error; }
    },
    async readdir(ino, handle, offset, maximum, settings) {
      const directory = directories.get(handle);
      if (!directory || directory.ino !== ino) throw new FsError("EBADF");
      return sourceFs.readdir(directory.source.ino, handle, offset, maximum, settings);
    },
    async releasedir(ino, handle) {
      const directory = directories.get(handle);
      if (!directory || directory.ino !== ino) throw new FsError("EBADF");
      directories.delete(handle);
      try { await sourceFs.releasedir(directory.source.ino, handle); }
      finally { await directory.source.forget(); }
    },
    async lookup(parent, name, settings) {
      const base = paths.get(parent);
      if (base === undefined) return memory.lookup(parent, name, settings);
      const path = joinPath(base, new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(name));
      await load(path);
      const entry = await memory.lookup(parent, name, settings);
      paths.set(entry.ino, path);
      return entry;
    },
  };
  const { stdinInput: ignoredStdinInput, ...rest } = context;
  return { ...rest, fs, stdin: decode("-") };
}
