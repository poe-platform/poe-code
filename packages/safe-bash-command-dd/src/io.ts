import { FsError, readBytes } from "@poe-code/safe-fs/core";
import { BytePath } from "@poe-code/safe-fs/contracts";
import type { FsOptions } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts/command";
import { writeBytes } from "safe-bash-contracts/io";
import { writeFileOutputCounted } from "safe-bash-contracts/filesystem-output-budget";
import { openCommandFile } from "safe-bash-contracts/filesystem-descriptor";
import { yieldTurn } from "safe-bash-contracts/yield";
import { DdError } from "./options.js";

export interface DdFileRequest {
  readonly direction: "input" | "output";
  readonly path?: string | BytePath;
  readonly flags: ReadonlySet<string>;
  readonly creation: "allow" | "exclusive" | "never";
  readonly truncate: boolean;
  readonly seek: bigint;
  readonly synchronization?: "data" | "all";
  readonly blockSize: number;
  readonly maxBufferBytes: number;
  readonly maxReadOperations: number;
}

export interface DdFileHandle {
  // EINTR means no bytes were transferred and the operation can be retried.
  // Report any accepted prefix as a successful short read/write instead.
  readonly size?: bigint;
  readonly type?: string;
  read?(size: number, options: FsOptions): Promise<Uint8Array>;
  write?(bytes: Uint8Array, options: FsOptions): Promise<number>;
  seek?(offset: bigint, options: FsOptions): Promise<void>;
  getSize?(options: FsOptions): Promise<bigint>;
  getPosition?(options: FsOptions): Promise<bigint>;
  truncate?(length: bigint, options: FsOptions): Promise<void>;
  sync?(dataOnly: boolean, options: FsOptions): Promise<void>;
  close(): Promise<void>;
  acknowledgeCloseFailure?(reason: unknown): boolean;
}

export type DdFileOpener = (context: CommandContext, request: DdFileRequest) => Promise<DdFileHandle>;

const countedHandles = new WeakSet<DdFileHandle>();
const filesystemFlags = ["directory", "nolinks", "direct", "cio", "noatime", "nocache", "nonblock"] as const;

export async function writeDdOutput(context: CommandContext, handle: DdFileHandle, chunk: Uint8Array, options: FsOptions, named: boolean): Promise<number> {
  if (!handle.write) throw new FsError("EBADF");
  return retryInterrupted(context, () => named && !countedHandles.has(handle)
    ? writeFileOutputCounted(context, chunk, () => handle.write!(chunk, options)) : handle.write!(chunk, options));
}

export async function retryInterrupted<T>(context: CommandContext, operation: () => Promise<T>): Promise<T> {
  for (;;) {
    context.signal.throwIfAborted();
    context.checkBudget?.();
    try { return await operation(); }
    catch (error) {
      context.signal.throwIfAborted();
      if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "EINTR") throw error;
      await yieldTurn(context.signal);
    }
  }
}

async function openDescriptor(context: CommandContext, target: string | BytePath, request: DdFileRequest): Promise<DdFileHandle> {
  const path = typeof target === "string" ? target : new TextDecoder("utf-8", { ignoreBOM: true }).decode(target.bytes());
  const input = request.direction === "input";
  const writeSync = !input && request.flags.has("sync") ? "all" : !input && request.flags.has("dsync") ? "data" : undefined;
  const append = !input && request.flags.has("append");
  const ioFlags = new Set(filesystemFlags.filter(flag => request.flags.has(flag)));
  const descriptor = await openCommandFile({ ...context, descriptorCleanup: "caller" }, target, {
    access: input ? "read" : "write",
    ...(ioFlags.size ? { ioFlags } : {}),
    ...(!input ? { writeOperation: append ? "append" as const : "write" as const } : {}),
    flag: input || request.creation === "never" ? "r" : request.creation === "exclusive" ? "wx" : request.truncate ? "w" : "a",
    ...(request.flags.has("nofollow") ? { noFollow: true } : {}),
  });
  try {
    if (!input && request.creation === "never" && request.truncate && descriptor.attr.type === "file") await descriptor.setattr({ size: 0n });
    const stat = await descriptor.getattr();
    const info = await descriptor.fileInfo();
    let position = 0n;
    let positionKnown = true;
    let closed = false;
    const handle: DdFileHandle = {
      size: stat.size, type: stat.type,
      async getSize(options) { return (await descriptor.getattr(options)).size; },
      async getPosition(options) {
        context.signal.throwIfAborted();
        options.signal?.throwIfAborted();
        if (closed) throw new FsError("EBADF", { path });
        if (!positionKnown) throw new FsError("ENOTSUP", { path, syscall: "getPosition" });
        return position;
      },
      ...(input ? { async read(size: number, options: FsOptions) {
        const bytes = await descriptor.read(position, size, options);
        if (!(bytes instanceof Uint8Array) || bytes.length > size) throw new FsError("EIO", { path, syscall: "read" });
        position += BigInt(bytes.length);
        return bytes;
      } } : { async write(chunk: Uint8Array, options: FsOptions) {
        const receipt = append ? await descriptor.append(chunk, options) : undefined;
        const count = receipt?.count ?? await descriptor.write(position, chunk, options);
        if (!Number.isSafeInteger(count) || count < 0 || count > chunk.length) throw new FsError("EIO", { path, syscall: "write" });
        if (append) {
          positionKnown = receipt!.position !== undefined;
          if (positionKnown) position = receipt!.position!;
        } else position += BigInt(count);
        if (writeSync !== undefined) await retryInterrupted(context, () => descriptor.fsync(writeSync === "data", options));
        return count;
      } }),
      ...(info?.seekable ? { async seek(offset: bigint, options: FsOptions) {
        context.signal.throwIfAborted();
        options.signal?.throwIfAborted();
        if (closed) throw new FsError("EBADF", { path, syscall: "seek" });
        if (offset < 0n) throw new DdError(`${input ? "input" : "output"} offset limit exceeded`);
        position = offset;
        positionKnown = true;
      } } : {}),
      ...(!input && stat.type === "file" && context.fs.setattr ? { async truncate(length: bigint, options: FsOptions) {
        if (length < 0n) throw new DdError("output offset limit exceeded");
        await descriptor.setattr({ size: length }, options);
      } } : {}),
      ...(context.fs.fsync ? { sync: descriptor.fsync } : {}),
      close() { closed = true; return descriptor.release(); },
      acknowledgeCloseFailure: descriptor.acknowledgeReleaseFailure,
    };
    if (!input) countedHandles.add(handle);
    return handle;
  } catch (error) {
    try { await descriptor.release(); }
    catch (reason) {
      context.registerCleanup?.(async () => {
        context.signal.throwIfAborted();
        throw reason;
      });
    }
    context.signal.throwIfAborted();
    throw error;
  }
}

export function errorMessage(error: unknown): string {
  const descriptions: Readonly<Record<string, string>> = {
    ENOENT: "No such file or directory", EACCES: "Permission denied", EPERM: "Operation not permitted",
    EEXIST: "File exists", EISDIR: "Is a directory", ENOTDIR: "Not a directory", ELOOP: "Too many levels of symbolic links",
    EIO: "Input/output error", ENOTSUP: "Operation not supported", EROFS: "Read-only file system",
    EFBIG: "File too large", ENOSPC: "No space left on device", EPIPE: "Broken pipe", EINVAL: "Invalid argument",
    EMLINK: "Too many links", EAGAIN: "Resource temporarily unavailable", ESPIPE: "Illegal seek", EBADF: "Bad file descriptor",
  };
  if (error instanceof DdError) return error.message;
  if (typeof error === "object" && error !== null && "code" in error) {
    const description = descriptions[String(error.code)];
    if (description) return description;
  }
  return error instanceof Error ? error.message : String(error);
}

export async function openDdFile(context: CommandContext, request: DdFileRequest): Promise<DdFileHandle> {
  const signal = context.signal;
  signal.throwIfAborted();
  for (const flag of request.flags) {
    if (["binary", "text", "noctty", "count_bytes", "skip_bytes", "seek_bytes", "fullblock"].includes(flag)) continue;
    if (flag === "append") continue;
    if (flag === "nofollow") continue;
    if (request.path !== undefined && filesystemFlags.some(candidate => candidate === flag)) continue;
    if ((request.direction === "input" || request.path !== undefined) && (flag === "dsync" || flag === "sync")) continue;
    throw new DdError(`${flag}: Operation not supported by the filesystem stream adapter`);
  }
  let path = request.path;
  if (typeof path === "string") {
    if (path && !path.startsWith("/")) path = `${context.cwd}/${path}`;
  } else if (path !== undefined) {
    const name = path.bytes();
    if (name[0] !== 47) {
      const cwd = new TextEncoder().encode(`${context.cwd}/`);
      const absolute = new Uint8Array(cwd.length + name.length);
      absolute.set(cwd);
      absolute.set(name, cwd.length);
      path = new BytePath(absolute);
    }
  }
  if (path !== undefined) return openDescriptor(context, path, request);
  if (request.synchronization && !context.stdoutFile?.sync) throw new DdError(`${request.synchronization === "all" ? "fsync" : "fdatasync"}: Operation not supported by the filesystem stream adapter`);
  if (path === undefined && request.direction === "input" && context.stdinInput) {
    const input = context.stdinInput;
    const start = input.position;
    let closed = false;
    return {
      ...(input.stat ? { size: input.stat.size > BigInt(start) ? input.stat.size - BigInt(start) : 0n, type: input.stat.type } : {}),
      async read(size, options) {
        signal.throwIfAborted();
        if (closed) throw new FsError("EBADF");
        try {
          const result = await input.read(size, options.signal ?? signal);
          return result.done ? new Uint8Array() : result.value;
        } catch (error) {
          if (!input.seek && input.stat?.type !== "fifo" && typeof error === "object" && error !== null && "code" in error && error.code === "EINTR") {
            throw new DdError("interrupted input stream cannot resume");
          }
          throw error;
        }
      },
      ...(input.seek ? { async seek(offset: bigint, options: FsOptions) {
        signal.throwIfAborted();
        if (closed) throw new FsError("EBADF");
        const position = BigInt(start) + offset;
        if (position < 0n || position > BigInt(Number.MAX_SAFE_INTEGER)) throw new DdError("input offset limit exceeded");
        await input.seek!(Number(position), options.signal ?? signal);
      } } : {}),
      async close() { closed = true; },
    };
  }
  if (request.direction === "input") {
    let iterator: AsyncIterator<Uint8Array> | undefined;
    let pending = new Uint8Array();
    let consumed = 0;
    let pulls = 0;
    let closed = false;
    const closeIterator = async (): Promise<void> => {
      const current = iterator;
      iterator = undefined;
      pending = new Uint8Array();
      consumed = 0;
      await current?.return?.();
    };
    return {
      async read(size) {
        signal.throwIfAborted();
        if (closed) throw new FsError("EBADF");
        iterator ??= readBytes(context.stdin, signal)[Symbol.asyncIterator]();
        while (consumed === pending.length) {
          if (++pulls > request.maxReadOperations) throw new DdError("input operation limit exceeded");
          let result: IteratorResult<Uint8Array>;
          try { result = await iterator.next(); }
          catch (error) {
            if (typeof error === "object" && error !== null && "code" in error && error.code === "EINTR") {
              throw new DdError("interrupted input stream cannot resume");
            }
            throw error;
          }
          if (result.done) return new Uint8Array();
          if (result.value.byteLength > request.maxBufferBytes) throw new DdError("input buffer limit exceeded");
          pending = new Uint8Array(result.value);
          consumed = 0;
          if (pending.length === 0) await yieldTurn(signal);
        }
        const count = Math.min(size, pending.length - consumed);
        const result = new Uint8Array(pending.subarray(consumed, consumed + count));
        consumed += count;
        return result;
      },
      async close() { closed = true; await closeIterator(); },
    };
  }

  if (path === undefined) {
    const output = context.stdoutFile;
    if (request.flags.has("append") && output) {
      if (!output.enableAppend) throw new DdError("append: Operation not supported by the filesystem stream adapter");
      output.enableAppend();
    }
    const start = output?.position;
    const stat = await output?.getattr?.({ signal });
    let closed = false;
    return {
      ...(stat && start !== undefined ? {
        type: stat.type, size: stat.size > start ? stat.size - start : 0n,
        async getSize(options: FsOptions) {
          if (closed) throw new FsError("EBADF");
          const size = (await output!.getattr!(options)).size;
          return size > start ? size - start : 0n;
        },
        async getPosition(options: FsOptions) {
          signal.throwIfAborted();
          options.signal?.throwIfAborted();
          if (closed) throw new FsError("EBADF");
          if (output?.position === undefined) throw new FsError("ENOTSUP");
          return output.position - start;
        },
        ...(stat.type === "file" && output?.setattr ? { async truncate(length: bigint, options: FsOptions) {
          signal.throwIfAborted();
          options.signal?.throwIfAborted();
          if (closed) throw new FsError("EBADF");
          if (length < 0n) throw new DdError("output offset limit exceeded");
          await output.setattr!({ size: start + length }, options);
        } } : {}),
      } : {}),
      async write(chunk) {
        if (closed) throw new FsError("EBADF");
        await writeBytes(context.stdout, chunk, signal);
        return chunk.length;
      },
      async seek(offset, options) {
        signal.throwIfAborted();
        options.signal?.throwIfAborted();
        if (closed) throw new FsError("EBADF");
        if (!output?.seek) throw new FsError("ESPIPE");
        if (start === undefined) throw new FsError("ENOTSUP");
        if (offset < 0n) throw new DdError("output offset limit exceeded");
        await output.seek(start + offset, options);
      },
      ...(output?.sync ? { async sync(dataOnly: boolean, options: FsOptions) {
        signal.throwIfAborted();
        options.signal?.throwIfAborted();
        if (closed) throw new FsError("EBADF");
        await output.sync!(dataOnly, options);
      } } : {}),
      async close() { closed = true; },
    };
  }
  throw new FsError("EBADF");
}
