import { PythonDirectory } from "./directory.js";
import { parsePythonFsRequest } from "./request.js";
import { composeAbortSignals } from "../contracts/abort.js";
import { finishCleanup } from "../contracts/cleanup.js";
import { FsError } from "../contracts/errors.js";
import type { MkdirOptions } from "../contracts/filesystem.js";
import type { FuseFileSystem } from "../contracts/fuse.js";
import { fileOffset } from "../contracts/object.js";
import { openFuseFile, resolveFusePath, realpathFusePath, readlinkFusePath, readFuseDirectory, accessFusePath } from "../fs/fuse-runtime.js";
import { resolveFuseParent, mkdirFusePath, rmdirFusePath, renameFusePath, linkFusePath, symlinkFusePath, setattrFusePath } from "../fs/fuse-path-mutations.js";
import { translatePythonOpenFlags } from "./flags.js";

type PythonOpenFile = Pick<Awaited<ReturnType<typeof openFuseFile>>, "ino" | "fh" | "release"> & { access: "read" | "write" | "readwrite"; position: bigint | undefined; append: boolean; tail: Promise<unknown> };

import { validatePath } from "../contracts/virtual-path.js";

export type PythonFsRequest = (
  | { readonly op: "open"; readonly args: readonly [string, number, number?] }
  | { readonly op: "read"; readonly args: readonly [number, number, number | null] }
  | { readonly op: "write"; readonly args: readonly [number, Uint8Array, number | null] }
  | { readonly op: "directoryNext" | "directoryRewind" | "fstat" | "close" | "position" | "fileInfo" | "releaseLocks"; readonly args: readonly [number] }
  | { readonly op: "directoryLookup"; readonly args: readonly [number, string] }
  | { readonly op: "getlk" | "setlk"; readonly args: readonly [number, number, number, number | null] }
  | { readonly op: "ftruncate"; readonly args: readonly [number, number] }
  | { readonly op: "sync" | "setAppend"; readonly args: readonly [number, boolean] }
  | { readonly op: "directoryOpen" | "stat" | "lstat" | "readdir" | "realpath" | "readlink" | "rm" | "rmdir" | "rmtree" | "rmtreeSupported"; readonly args: readonly [string] }
  | { readonly op: "rename" | "symlink" | "link"; readonly args: readonly [string, string] }
  | { readonly op: "mkdir"; readonly args: readonly [string, MkdirOptions?] }
  | { readonly op: "chmod" | "truncate" | "access"; readonly args: readonly [string, number] }
  | { readonly op: "utimes" | "lutimes"; readonly args: readonly [string, number | bigint | null, number | bigint | null] }
) & { readonly directory?: number; readonly targetDirectory?: number };

export interface PythonFileSystemOptions {
  readonly cwd: string;
  readonly signal?: AbortSignal;
  readonly maxTransferBytes?: number;
  readonly maxOpenFiles?: number;
  readonly maxDirectoryEntries?: number;
  /** Host output accounting for each settled write or append. */
  readonly write?: (bytes: Uint8Array, perform: () => Promise<number>) => Promise<number>;
}

/** Async half of a worker RPC filesystem. Never run this on an Atomics.wait-blocked interpreter thread. */
export class PythonFileSystem {
  readonly #fs: FuseFileSystem;
  readonly #cwd: string;
  readonly #transfer: number;
  readonly #limit: number;
  readonly #directoryLimit: number;
  readonly #write: PythonFileSystemOptions["write"];
  readonly #signal: AbortSignal | undefined;
  readonly #abort = new AbortController();
  readonly #scope: ReturnType<typeof composeAbortSignals>;
  readonly #lockOwner = {};
  readonly #handles = new Map<number, PythonOpenFile | PythonDirectory>();
  readonly #pending = new Set<Promise<unknown>>();
  #acquiring = 0;
  #next = 1;
  #closing: Promise<void> | undefined;

  constructor(fs: FuseFileSystem, options: PythonFileSystemOptions) {
    this.#fs = fs;
    validatePath(options.cwd);
    if (!options.cwd.startsWith("/")) throw new FsError("EINVAL", { syscall: "python filesystem", path: options.cwd, message: "cwd must be absolute" });
    this.#cwd = options.cwd;
    this.#transfer = options.maxTransferBytes ?? Infinity;
    this.#limit = options.maxOpenFiles ?? Infinity;
    this.#directoryLimit = options.maxDirectoryEntries ?? Infinity;
    for (const limit of [this.#transfer, options.maxOpenFiles, options.maxDirectoryEntries]) if (limit !== undefined && limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 1)) throw new FsError("EINVAL", { syscall: "python filesystem" });
    this.#write = options.write;
    this.#signal = options.signal;
    this.#scope = composeAbortSignals([...(options.signal === undefined ? [] : [options.signal]), this.#abort.signal]);
  }

  dispatch(value: unknown): Promise<unknown> {
    if (this.#closing) return Promise.reject(new FsError("EBADF"));
    let request: PythonFsRequest;
    try {
      request = parsePythonFsRequest(value, this.#transfer);
      if (request.op !== "close" && request.op !== "releaseLocks") this.#scope.signal.throwIfAborted();
    } catch (error) { return Promise.reject(this.#scope.signal.aborted ? this.#scope.signal.reason : error); }
    const operation = this.#execute(request);
    this.#pending.add(operation);
    void operation.then(() => this.#pending.delete(operation), () => this.#pending.delete(operation));
    return operation;
  }

  #path(path: string): string {
    validatePath(path);
    if (path.length === 0) throw new FsError("ENOENT", { syscall: "resolve", path });
    return path.startsWith("/") ? path : `${this.#cwd === "/" ? "" : this.#cwd}/${path}`;
  }

  #handle(id: number): PythonOpenFile {
    const handle = this.#handles.get(id);
    if (!handle || handle instanceof PythonDirectory) throw new FsError("EBADF");
    return handle;
  }

  #run<T>(handle: PythonOpenFile, action: () => T | Promise<T>): Promise<T> {
    const operation = handle.tail.then(action);
    handle.tail = operation.catch(() => {});
    return operation;
  }

  async #acquire(open: () => PythonOpenFile | PythonDirectory | Promise<PythonOpenFile | PythonDirectory>): Promise<number> {
    if (this.#handles.size + this.#acquiring >= this.#limit || !Number.isSafeInteger(this.#next)) throw new FsError("EMFILE", { syscall: "open" });
    this.#acquiring++;
    let handle: PythonOpenFile | PythonDirectory | undefined;
    try {
      handle = await open();
      if (handle instanceof PythonDirectory) await handle.prepare();
      this.#scope.signal.throwIfAborted();
      const id = this.#next++;
      this.#handles.set(id, handle);
      return id;
    } catch (error) {
      if (handle) try { await (handle instanceof PythonDirectory ? handle.close() : handle.release({ discard: true })); } catch { /* Preserve acquisition failure. */ }
      this.#scope.signal.throwIfAborted();
      throw error;
    } finally { this.#acquiring--; }
  }

  #size(size: number): void {
    if (!Number.isSafeInteger(size) || size < 0) throw new FsError("EINVAL");
    if (size > this.#transfer) throw new FsError("EFBIG", { message: "Python filesystem transfer exceeds configured limit" });
  }

  async #release(handle: PythonOpenFile, discard: boolean): Promise<void> {
    let failed = false;
    try { await this.#fs.releaseLocks?.(handle.ino, handle.fh, this.#lockOwner); }
    catch (error) { failed = true; throw error; }
    finally { await finishCleanup(() => handle.release({ discard }), failed); }
  }

  async #execute(request: PythonFsRequest): Promise<unknown> {
    if (request.op === "close") {
      const [id] = request.args;
      const handle = this.#handles.get(id);
      if (!handle) throw new FsError("EBADF");
      this.#handles.delete(id);
      if (handle instanceof PythonDirectory) await handle.close();
      else {
        await handle.tail;
        let failed = false;
        try {
          if (handle.access !== 'read' && !this.#scope.signal.aborted) await this.#fs.flush?.(handle.ino, handle.fh, { signal: this.#scope.signal });
        } catch (error) { failed = true; throw error; }
        finally { await finishCleanup(() => this.#release(handle, failed || this.#scope.signal.aborted), failed); }
      }
      return;
    }
    if (request.op === "releaseLocks") {
      const handle = this.#handle(request.args[0]);
      return this.#run(handle, () => this.#fs.releaseLocks?.(handle.ino, handle.fh, this.#lockOwner));
    }
    const signal = this.#scope.signal;
    signal.throwIfAborted();
    const directoryRoot = async (id: number) => {
      const handle = this.#handles.get(id);
      if (!(handle instanceof PythonDirectory)) throw new FsError("EBADF");
      return (await handle.stat()).ino;
    };
    const options = { signal,
      ...(request.directory === undefined ? {} : { root: await directoryRoot(request.directory) }) };
    const operand = (value: string) => request.directory === undefined ? this.#path(value) : value;
    const fs = this.#fs;
    switch (request.op) {
      case "open": {
        const [path, flags, mode] = request.args;
        const supplied = translatePythonOpenFlags(flags, mode);
        return this.#acquire(async () => {
          if (supplied.anonymous) {
            if (!fs.createAnonymous) throw new FsError("ENOTSUP", { syscall: "open", path });
            const directory = await resolveFusePath(fs, operand(path), { ...options, followFinal: !supplied.noFollow });
            try {
              if (directory.attr.type !== "directory") throw new FsError("ENOTDIR", { syscall: "open", path });
              const entry = await fs.createAnonymous(directory.ino, supplied.mode!, options);
              return { ino: entry.ino, fh: entry.fh, access: supplied.access!, position: 0n, append: Boolean(flags & 1024), tail: Promise.resolve(),
                async release(settings) {
                  const results = await Promise.allSettled([
                    () => fs.release(entry.ino, entry.fh, settings), () => fs.forget(entry.ino, 1), directory.forget,
                  ].map(cleanup => Promise.resolve().then(cleanup)));
                  for (const result of results) if (result.status === 'rejected') throw result.reason;
                },
              };
            } catch (error) { await directory.forget().catch(() => {}); throw error; }
          }
          const handle = await openFuseFile(fs, operand(path), { ...supplied, ...options });
          try {
            if ((flags & 512) && supplied.flag === "r") {
              if (!fs.setattr) throw new FsError("ENOTSUP", { syscall: "open", path });
              await fs.setattr(handle.ino, { size: 0n }, handle.fh, options);
            }
            return { ...handle, access: supplied.access!, position: 0n, append: Boolean(flags & 1024), tail: Promise.resolve() };
          } catch (error) { await handle.release({ discard: true }).catch(() => {}); throw error; }
        });
      }

      case "directoryOpen": return this.#acquire(() => new PythonDirectory(fs, operand(request.args[0]), options, this.#directoryLimit));
      case "directoryNext": case "directoryRewind": case "directoryLookup": {
        const handle = this.#handles.get(request.args[0]);
        if (!(handle instanceof PythonDirectory)) throw new FsError("EBADF");
        if (request.op === 'directoryLookup') return handle.lookup(request.args[1]);
        return request.op === 'directoryNext' ? handle.next() : handle.rewind();
      }
      case "getlk": case "setlk": {
        const [id, type, start, end] = request.args;
        const handle = this.#handle(id);
        if (![0, 1, 2].includes(type) || !Number.isSafeInteger(start) || start < 0
          || end !== null && (!Number.isSafeInteger(end) || end <= start)
          || request.op === "getlk" && type === 2) throw new FsError("EINVAL");
        if (request.op === "setlk" && (type === 0 && handle.access === "write" || type === 1 && handle.access === "read")) throw new FsError("EBADF");
        return this.#run(handle, async () => {
          if (!fs.getlk || !fs.setlk || !fs.releaseLocks) throw new FsError("ENOTSUP", { syscall: request.op });
          const lock = { type: type === 0 ? "read" as const : type === 1 ? "write" as const : "unlock" as const,
            start: BigInt(start), end: end === null ? null : BigInt(end) };
          if (request.op === "setlk") return fs.setlk(handle.ino, handle.fh, this.#lockOwner, lock, options);
          const conflict = await fs.getlk(handle.ino, handle.fh, this.#lockOwner, lock, options);
          if (!conflict) return null;
          if (conflict.start > BigInt(Number.MAX_SAFE_INTEGER) || conflict.end !== null && conflict.end > BigInt(Number.MAX_SAFE_INTEGER)) throw new FsError("EFBIG");
          return { type: conflict.type === "read" ? 0 : 1, start: Number(conflict.start), end: conflict.end === null ? null : Number(conflict.end) };
        });
      }
      case "fileInfo": {
        const handle = this.#handle(request.args[0]);
        return this.#run(handle, () => {
          if (!fs.fileInfo) throw new FsError("ENOTSUP");
          return fs.fileInfo(handle.ino, handle.fh, options);
        });
      }
      case "fstat": {
        const directory = this.#handles.get(request.args[0]);
        if (directory instanceof PythonDirectory) return directory.stat();
        const handle = this.#handle(request.args[0]);
        return this.#run(handle, async () => ({ ino: handle.ino, attr: await fs.getattr(handle.ino, handle.fh, options) }));
      }
      case "setAppend": {
        const [id, append] = request.args;
        const handle = this.#handle(id);
        return this.#run(handle, () => { handle.append = append; });
      }
      case "position": {
        const handle = this.#handle(request.args[0]);
        return this.#run(handle, () => {
          if (handle.position === undefined) throw new FsError("ENOTSUP");
          if (handle.position > BigInt(Number.MAX_SAFE_INTEGER)) throw new FsError("EFBIG");
          return Number(handle.position);
        });
      }
      case "read": {
        const [id, length, position] = request.args;
        this.#size(length);
        const handle = this.#handle(id);
        if (handle.access === "write") throw new FsError("EBADF");
        return this.#run(handle, async () => {
          const offset = position === null ? handle.position : fileOffset(position);
          if (offset === undefined) throw new FsError("ENOTSUP");
          const bytes = await fs.read(handle.ino, handle.fh, offset, length, options);
          if (!(bytes instanceof Uint8Array) || bytes.length > length) throw new FsError("EIO");
          if (position === null) handle.position = offset + BigInt(bytes.length);
          return new Uint8Array(bytes);
        });
      }
      case "write": {
        const [id, data, position] = request.args;
        if (!(data instanceof Uint8Array)) throw new FsError("EINVAL");
        this.#size(data.byteLength);
        const owned = data.slice();
        const handle = this.#handle(id);
        if (handle.access === "read") throw new FsError("EBADF");
        return this.#run(handle, async () => {
          const perform = async () => {
            let count: number;
            if (handle.append) {
              if (position !== null) throw new FsError("EINVAL");
              if (!fs.append) throw new FsError("ENOTSUP");
              const receipt = await fs.append(handle.ino, handle.fh, owned, options);
              count = receipt.count;
              handle.position = receipt.position;
            } else {
              if (!fs.write) throw new FsError("ENOTSUP");
              const offset = position === null ? handle.position : fileOffset(position);
              if (offset === undefined) throw new FsError("ENOTSUP");
              count = await fs.write(handle.ino, handle.fh, offset, owned, options);
              if (position === null) handle.position = offset + BigInt(count);
            }
            if (!Number.isSafeInteger(count) || count < 0 || count > owned.length) throw new FsError("EIO");
            return count;
          };
          return this.#write ? this.#write(owned, perform) : perform();
        });
      }
      case "ftruncate": {
        const handle = this.#handle(request.args[0]);
        if (handle.access === "read") throw new FsError("EBADF");
        return this.#run(handle, async () => {
          if (!fs.setattr) throw new FsError("ENOTSUP");
          await fs.setattr(handle.ino, { size: fileOffset(request.args[1]) }, handle.fh, options);
        });
      }
      case "sync": {
        const handle = this.#handle(request.args[0]);
        return this.#run(handle, () => {
          if (!fs.fsync) throw new FsError("ENOTSUP");
          return fs.fsync(handle.ino, handle.fh, request.args[1], options);
        });
      }
      case "stat":
      case "lstat": {
        const entry = await resolveFusePath(fs, operand(request.args[0]), { ...options, followFinal: request.op === "stat" });
        try { return { ino: entry.ino, attr: entry.attr }; }
        finally { await entry.forget(); }
      }
      case "realpath": return realpathFusePath(fs, operand(request.args[0]), options);
      case "readdir": {
        const entries = await readFuseDirectory(fs, operand(request.args[0]), { ...options, maxEntries: this.#directoryLimit });
        return entries.map(entry => ({ name: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(entry.name), type: entry.type }));
      }
      case "access": return accessFusePath(fs, operand(request.args[0]), request.args[1], options);
      case "mkdir": return mkdirFusePath(fs, operand(request.args[0]), { ...request.args[1], ...options });
      case "rm": {
        if(!fs.unlink)throw new FsError("ENOTSUP");
        const parent=await resolveFuseParent(fs,operand(request.args[0]),options);
        try{return await fs.unlink(parent.ino,parent.name,options);}finally{await parent.forget();}
      }
      case "rmdir": return rmdirFusePath(fs, operand(request.args[0]), options);
      case "rmtreeSupported": {
        if (!fs.removeTree) return false;
        const entry=await resolveFusePath(fs,operand(request.args[0]),options);
        try{return entry.attr.treeRemoval === true;}finally{await entry.forget();}
      }
      case "rmtree": {
        const path = operand(request.args[0]);
        // Conditional atomic removal is an owning core operation, never a walk/unlink loop.
        if (!fs.removeTree) throw new FsError("ENOTSUP", { syscall: "rmtree", path });
        const parent = await resolveFuseParent(fs, path, options);
        let entry;
        try {
          entry = await fs.lookup(parent.ino, parent.name, options);
          options.signal?.throwIfAborted();
          if (entry.attr.type !== "directory") throw new FsError("ENOTDIR", { syscall: "rmtree", path });
          if (entry.attr.revision === undefined) throw new FsError("ENOTSUP", { syscall: "rmtree", path });
          return await fs.removeTree(parent.ino, parent.name, { ...options, ancestors:parent.ancestors, expected: entry.attr.revision });
        } finally {
          try { if (entry) await fs.forget(entry.ino, 1); }
          finally { await parent.forget(); }
        }
      }
      case "rename": case "link": {
        const destination = request.targetDirectory === undefined ? this.#path(request.args[1]) : request.args[1];
        const controls = request.directory === undefined && request.targetDirectory === undefined ? options
          : { ...options, destinationRoot: request.targetDirectory === undefined ? fs.root : await directoryRoot(request.targetDirectory) };
        return (request.op === "rename" ? renameFusePath : linkFusePath)(fs, operand(request.args[0]), destination, controls);
      }
      case "readlink": return readlinkFusePath(fs, operand(request.args[0]), options);
      case "symlink": return symlinkFusePath(fs, request.args[0], operand(request.args[1]), options);
      case "chmod": {
        if (!Number.isSafeInteger(request.args[1])) throw new FsError("EINVAL", { syscall: "chmod" });
        await setattrFusePath(fs, operand(request.args[0]), { mode: request.args[1] & 0o7777 }, options);
        return;
      }
      case "truncate": {
        await setattrFusePath(fs, operand(request.args[0]), { size: fileOffset(request.args[1]) }, options);
        return;
      }
      case "utimes": case "lutimes": {
        const [path, atime, mtime] = request.args;
        if (atime === null && mtime === null) return;
        await setattrFusePath(fs, operand(path), {
          ...(atime === null ? {} : { atimeNs: typeof atime === "bigint" ? atime : BigInt(Math.trunc(atime * 1e6)) }),
          ...(mtime === null ? {} : { mtimeNs: typeof mtime === "bigint" ? mtime : BigInt(Math.trunc(mtime * 1e6)) }),
        }, { ...options, followFinal: request.op === "utimes" });
        return;
      }

    }
    throw new FsError("ENOTSUP", { syscall: request.op });
  }

  close(): Promise<void> {
    if (!this.#closing) {
      this.#closing = Promise.resolve().then(async () => {
        await Promise.allSettled([...this.#pending]);
        const handles = [...this.#handles.values()];
        this.#handles.clear();
        const results = await Promise.allSettled(handles.map(handle => handle instanceof PythonDirectory ? handle.close() : handle.tail.then(() => this.#release(handle, this.#signal?.aborted === true))));
        this.#scope.dispose();
        const failed = results.find(result => result.status === "rejected");
        if (failed?.status === "rejected") throw failed.reason;
      });
      this.#abort.abort(new FsError("ECANCELED", { syscall: "python filesystem close" }));
    }
    return this.#closing;
  }
}
