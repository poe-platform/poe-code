import { FsError, readBytes, type ByteSource, type CommandContext, type FuseFileSystem, type FuseInode, type FuseFileHandle, type FuseStat } from "safe-bash-contracts";
import { joinPath, pathOf } from "safe-bash-contracts/path";
import { resolveFusePath, scopeFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { gunzipMembers } from "./gunzip.js";
import { chunkBytes, DecodedBudget, type CompressionCommandOptions } from "./stream.js";
import { openCommandFile } from "safe-bash-contracts/filesystem-descriptor";
import { yieldTurn } from "safe-bash-contracts/yield";

export interface GzipHelperOptions extends CompressionCommandOptions { readonly replace?: boolean; }

type InputDecoding = (name: string) => "raw" | "strict" | "auto";

/** One invocation budget, including plain files and all gzip members. */
export function decodedInput(context: CommandContext, options: CompressionCommandOptions, select?: InputDecoding, fallbackSuffixes: readonly string[] = []) {
  return inputDecoder(context, options, select, fallbackSuffixes).read;
}

function inputDecoder(context: CommandContext, options: CompressionCommandOptions, select?: InputDecoding, fallbackSuffixes: readonly string[] = []) {
  const limit = options.maxDecodedBytes;
  if (limit !== undefined && limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 0)) {
    throw new RangeError("maxDecodedBytes must be a nonnegative safe integer or Infinity");
  }
  const budget = new DecodedBudget(limit);
  async function* read(name: string): ByteSource {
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
    const source = decodedSource(context, sourceName);
    const bytes = mode === "raw" ? source : gunzipMembers(source, context.signal, mode !== "strict", () => { warned = true; }, undefined, context.memoryBudget);
    for await (const chunk of bytes) {
      budget.admit(chunk.byteLength);
      yield chunk;
    }
    if (warned) throw new PublicDiagnostic(`${name}: decompression OK, trailing garbage ignored`);
  }
  return { read, budget };
}

/** Each owned input copy stays admitted until the decoder asks for another chunk. */
async function* decodedSource(context: CommandContext, name: string): ByteSource {
  if (name === "-") { yield* readBytes(context.stdin, context.signal); return; }
  const file = await openCommandFile({ fs: context.fs, signal: context.signal, descriptorCleanup: "caller" }, pathOf(context, name), { flag: "r", access: "read" });
  let total = 0;
  try {
    for (;;) {
      context.signal.throwIfAborted();
      let releaseCopy: (() => void) | undefined;
      try {
        let copy: Uint8Array;
        const releaseRead = context.memoryBudget?.reserve(chunkBytes);
        try {
          const bytes = await file.read(BigInt(total), chunkBytes);
          if (!(bytes instanceof Uint8Array) || bytes.length > chunkBytes) throw new FsError("EIO");
          if (!bytes.length) return;
          total += bytes.length;
          context.inputBudget?.check(total);
          releaseCopy = context.memoryBudget?.reserve(bytes.length);
          copy = new Uint8Array(bytes);
        } finally { releaseRead?.(); }
        yield copy;
      } finally { releaseCopy?.(); }
      await yieldTurn(context.signal);
    }
  } finally { await file.release(); }
}

/** Read-only decoded namespace; payloads belong to the caller's scratch backend. */
export function decodedContext(context: CommandContext, options: CompressionCommandOptions, select?: InputDecoding, followFinal: (name: string) => boolean = () => true): CommandContext {
  const { signal } = context;
  const sourceFs = scopeFuseFileSystem(context.fs, () => {}, signal);
  const sourceContext = { ...context, fs: sourceFs, signal };
  const { read: decode, budget } = inputDecoder(sourceContext, options, select);
  const replay = decodedInput(sourceContext, {}, select);
  type File = Awaited<ReturnType<NonNullable<FuseFileSystem["createAnonymous"]>>>;
  type Node = { path: string; attr: FuseStat; source?: Awaited<ReturnType<typeof resolveFusePath>>; raw?: boolean; storage?: FuseFileSystem; file?: File };
  type Handle = { ino: FuseInode; source?: FuseFileHandle; release?: (() => void) | undefined; bytes?: Uint8Array | undefined; iterator?: AsyncIterator<Uint8Array> | undefined; pending?: Uint8Array | undefined; position: bigint; queue: Promise<void> };
  const root = {} as FuseInode;
  const nodes = new Map<FuseInode, Node>();
  const loaded = new Map<string, Promise<FuseInode>>();
  const handles = new Map<FuseFileHandle, Handle>();
  const scratch = new Set<FuseInode>();
  const directories = new Map<import("@poe-code/safe-fs").FuseDirectoryHandle, { ino: FuseInode; source: FuseInode }>();
  const node = (ino: FuseInode): Node => {
    const entry = nodes.get(ino);
    if (!entry) throw new FsError("EBADF");
    return entry;
  };
  const handle = (ino: FuseInode, fh: FuseFileHandle): Handle => {
    const entry = handles.get(fh);
    if (!entry || entry.ino !== ino) throw new FsError("EBADF");
    return entry;
  };
  const load = (path: string): Promise<FuseInode> => {
    let pending = loaded.get(path);
    if (!pending) {
      pending = (async () => {
        const source = await resolveFusePath(sourceFs, path, { followFinal: followFinal(path) || select?.(path) !== "raw", signal });
        let storage: FuseFileSystem | undefined;
        let retained = false;
        try {
          const ino = {} as FuseInode;
          if (source.attr.type === "directory" || source.attr.type === "symlink") {
            nodes.set(ino, { path, attr: source.attr, source });
            retained = true;
            return ino;
          }
          if (select?.(path) === "raw") {
            await sourceFs.access(source.ino, 4, { signal });
            // Preserve whole-input limits without reading unrelated tails.
            const size = Number(source.attr.size);
            context.inputBudget?.check(size);
            budget.admit(size);
            nodes.set(ino, { path, attr: source.attr, source, raw: true });
            retained = true;
            return ino;
          }
          let file: File | undefined;
          // Missing scratch authority uses streaming replay, never a private RAM filesystem.
          if (context.fs.createAnonymous && context.fs.write) {
            storage = scopeFuseFileSystem(context.fs, () => {}, signal);
            try {
              const parent = await resolveFusePath(storage, pathOf(context, context.env.TMPDIR || context.cwd), { signal });
              try { file = await storage.createAnonymous!(parent.ino, 0o600, { signal }); }
              finally { await parent.forget(); }
            } catch (error) {
              if (!(error instanceof FsError) || !["ENOTSUP", "EROFS", "EACCES"].includes(error.code)) throw error;
              await storage.destroy();
              storage = undefined;
            }
          }
          let size = 0n;
          for await (const bytes of decode(path)) {
            for (let offset = 0; offset < bytes.length;) {
              signal.throwIfAborted();
              const window = bytes.subarray(offset, offset + chunkBytes);
              const count = file ? await storage!.write!(file.ino, file.fh, size, window, { signal }) : window.length;
              if (!Number.isSafeInteger(count) || count <= 0 || count > window.length) throw new FsError("EIO");
              offset += count;
              size += BigInt(count);
            }
          }
          signal.throwIfAborted();
          if (storage && file) {
            const attr = await storage.getattr(file.ino, file.fh, { signal });
            nodes.set(ino, { path, attr, storage, file });
          } else {
            nodes.set(ino, { path, attr: { ...source.attr, type: "file", size }, source });
            retained = true;
          }
          return ino;
        } catch (error) { await storage?.destroy().catch(() => {}); throw error; }
        finally { if (!retained) await source.forget(); }
      })();
      loaded.set(path, pending);
    }
    return pending;
  };
  const core: FuseFileSystem = {
    root,
    async destroy() {},
    async lookup(parent, name) {
      if (!name.length || name.includes(0) || name.includes(47)) throw new FsError("EINVAL");
      const base = parent === root ? "/" : node(parent).path;
      if (parent !== root && node(parent).attr.type !== "directory") throw new FsError("ENOTDIR");
      const ino = await load(joinPath(base, new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(name)));
      return { ino, attr: node(ino).attr };
    },
    async forget(ino, count) {
      // Decoded entries stay cached; consumer-owned scratch follows ordinary Fuse ownership.
      if (scratch.has(ino)) await sourceFs.forget(ino, count);
    },
    async createAnonymous(parent, mode, settings) {
      const ino = parent === root ? sourceFs.root : node(parent).source?.ino;
      if (!ino) throw new FsError("ENOTDIR");
      if (!sourceFs.createAnonymous) throw new FsError("ENOTSUP");
      const file = await sourceFs.createAnonymous(ino, mode, settings);
      scratch.add(file.ino);
      return file;
    },
    async write(ino, fh, offset, bytes, settings) {
      if (!scratch.has(ino) || !sourceFs.write) throw new FsError("EROFS");
      return sourceFs.write(ino, fh, offset, bytes, settings);
    },
    async setattr(ino, changes, fh, settings) {
      if (!scratch.has(ino) || !sourceFs.setattr) throw new FsError("EROFS");
      return sourceFs.setattr(ino, changes, fh, settings);
    },
    async access(ino, mask, settings) {
      if (scratch.has(ino)) return sourceFs.access(ino, mask, settings);
      if (mask & 2) throw new FsError("EROFS");
      if (ino !== root) node(ino);
    },
    async getattr(ino, fh, settings) {
      if (scratch.has(ino)) return sourceFs.getattr(ino, fh, settings);
      if (fh !== undefined) handle(ino, fh);
      if (ino === root) return sourceFs.getattr(sourceFs.root, undefined, settings);
      const entry = node(ino);
      if (entry.file) return entry.storage!.getattr(entry.file.ino, entry.file.fh, settings);
      await sourceFs.getattr(entry.source!.ino, undefined, settings);
      return entry.attr;
    },
    async open(ino, settings) {
      if (scratch.has(ino)) return sourceFs.open(ino, settings);
      if (settings?.access && settings.access !== "read") throw new FsError("EROFS");
      const entry = node(ino);
      if (entry.attr.type !== "file") throw new FsError("EISDIR");
      const fh = {} as FuseFileHandle;
      const held: Handle = { ino, position: 0n, queue: Promise.resolve() };
      if (entry.raw) held.source = await sourceFs.open(entry.source!.ino, settings);
      handles.set(fh, held);
      return fh;
    },
    async fileInfo(ino, fh, settings) {
      if (scratch.has(ino)) {
        if (!sourceFs.fileInfo) throw new FsError("ENOTSUP");
        return sourceFs.fileInfo(ino, fh, settings);
      }
      handle(ino, fh); return { seekable: true, wholeFile: true };
    },
    async seekEnd(ino, fh, settings) {
      if (scratch.has(ino)) {
        if (!sourceFs.seekEnd) throw new FsError("ENOTSUP");
        return sourceFs.seekEnd(ino, fh, settings);
      }
      handle(ino, fh); return node(ino).attr.size;
    },
    read(ino, fh, offset, size, settings) {
      if (scratch.has(ino)) return sourceFs.read(ino, fh, offset, size, settings);
      const readSignal = settings?.signal ?? signal;
      const held = handle(ino, fh);
      const result = held.queue.then(async () => {
        readSignal.throwIfAborted();
        if (offset < 0n || !Number.isSafeInteger(size) || size < 0) throw new FsError("EINVAL");
        held.bytes = undefined;
        held.release?.(); held.release = undefined;
        const entry = node(ino);
        const remaining = entry.attr.size > offset ? entry.attr.size - offset : 0n;
        const window = Math.min(size, chunkBytes);
        const count = remaining < BigInt(window) ? Number(remaining) : window;
        if (!count) return new Uint8Array();
        const release = context.memoryBudget?.reserve(count);
        try {
          let bytes: Uint8Array;
          if (entry.file || entry.raw) {
            const releaseRead = context.memoryBudget?.reserve(count);
            try {
              const borrowed = entry.raw
                ? await sourceFs.read(entry.source!.ino, held.source!, offset, count, { signal: readSignal })
                : await entry.storage!.read(entry.file!.ino, entry.file!.fh, offset, count, { signal: readSignal });
              if (!borrowed.length || borrowed.length > count) throw new FsError("EIO");
              bytes = new Uint8Array(borrowed);
            } finally { releaseRead?.(); }
          } else {
            if (offset < held.position) {
              held.pending = undefined;
              await held.iterator?.return?.();
              held.iterator = undefined;
              held.position = 0n;
            }
            held.iterator ??= replay(entry.path)[Symbol.asyncIterator]();
            bytes = new Uint8Array(count);
            let copied = 0;
            while (copied < count) {
              if (!held.pending?.length) {
                const next = await held.iterator.next();
                if (next.done) throw new FsError("EIO");
                held.pending = next.value;
              }
              if (held.position < offset) {
                const skip = Number(offset - held.position < BigInt(held.pending.length) ? offset - held.position : BigInt(held.pending.length));
                held.pending = held.pending.subarray(skip);
                held.position += BigInt(skip);
              } else {
                const length = Math.min(count - copied, held.pending.length);
                bytes.set(held.pending.subarray(0, length), copied);
                held.pending = held.pending.subarray(length);
                held.position += BigInt(length);
                copied += length;
              }
            }
          }
          readSignal.throwIfAborted();
          held.bytes = bytes;
          held.release = release;
          return held.bytes;
        } catch (error) { release?.(); throw error; }
      });
      held.queue = result.then(() => {}, () => {});
      return result;
    },
    async release(ino, fh, settings) {
      if (scratch.has(ino)) return sourceFs.release(ino, fh, settings);
      const held = handle(ino, fh);
      handles.delete(fh);
      await held.queue;
      held.bytes = undefined;
      held.pending = undefined;
      try {
        if (held.source !== undefined) await sourceFs.release(node(ino).source!.ino, held.source, settings);
        await held.iterator?.return?.();
      }
      finally { held.release?.(); }
    },
    async readlink(ino, settings) {
      const source = node(ino).source;
      if (!source || source.attr.type !== "symlink") throw new FsError("EINVAL");
      return sourceFs.readlink(source.ino, settings);
    },
    async opendir(ino, settings) {
      const source = ino === root ? sourceFs.root : node(ino).source?.ino;
      if (!source) throw new FsError("ENOTDIR");
      const dh = await sourceFs.opendir(source, settings);
      directories.set(dh, { ino, source });
      return dh;
    },
    async readdir(ino, dh, offset, maximum, settings) {
      const directory = directories.get(dh);
      if (!directory || directory.ino !== ino) throw new FsError("EBADF");
      return sourceFs.readdir(directory.source, dh, offset, maximum, settings);
    },
    async releasedir(ino, dh) {
      const directory = directories.get(dh);
      if (!directory || directory.ino !== ino) throw new FsError("EBADF");
      directories.delete(dh);
      await sourceFs.releasedir(directory.source, dh);
    },
  };
  const fs = scopeFuseFileSystem(core, () => {}, signal);
  const close = fs.destroy.bind(fs);
  let closing: Promise<void> | undefined;
  fs.destroy = () => closing ??= (async () => {
    const failures: unknown[] = [];
    // Close admissions and drain the scope before retiring its borrowed inputs.
    // Aborting here would replace source, decode-limit and caller failures.
    try { await close(); } catch (error) { failures.push(error); }
    const outcomes = await Promise.allSettled([...nodes.values()].flatMap(entry => entry.storage ? [entry.storage.destroy()] : []));
    for (const outcome of outcomes) if (outcome.status === "rejected") failures.push(outcome.reason);
    try { await sourceFs.destroy(); } catch (error) { failures.push(error); }
    nodes.clear(); loaded.clear(); handles.clear(); directories.clear(); scratch.clear();
    if (failures.length) throw failures[0];
  })();
  context.registerCleanup?.(fs.destroy);
  const { stdinInput: ignoredStdinInput, ...rest } = context;
  return { ...rest, fs, stdin: decode("-") };
}
