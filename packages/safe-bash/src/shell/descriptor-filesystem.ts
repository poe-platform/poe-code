import { FsError, type FuseAttributes, type FuseFileSystem, type FsOptions } from "../contracts/index.js";
import { readBytes, writeBytes } from "../contracts/io.js";
import { compareFuseInodes, createDeviceFuseFileSystem, resolveFusePath, type FuseDescriptorSource } from "@poe-code/safe-fs/runtime-core";
import type { Descriptor, IO } from "./runtime.js";
import { ShellInput } from "./input.js";
import { yieldTurn } from "../contracts/yield.js";
import type { AdmittedHandles, DescriptorRight } from "../contracts/command.js";

export const descriptorFileSystems = new WeakMap<NonNullable<Descriptor["file"]>, FuseFileSystem>();

function admittedSource(handles: AdmittedHandles, fd: number, maxInputBytes: number, failInputLimit: () => never): FuseDescriptorSource {
  const identity = {};
  let turn = Promise.resolve();
  const source: FuseDescriptorSource = {
    identity,
    async getattr(options) {
      const signal = options?.signal ?? new AbortController().signal;
      const lease = await handles.acquire(fd, ["stat"], signal);
      try { if (!lease.stat) throw new FsError("ENOTSUP"); return await lease.stat(signal); }
      finally { await lease.close(); }
    },
    async access(mask, options) {
      if (mask & 1) throw new FsError("EACCES");
      const rights: DescriptorRight[] = [];
      if (mask & 4) rights.push("read");
      if (mask & 2) rights.push("write");
      const lease = await handles.acquire(fd, rights.length ? rights : ["stat"], options?.signal ?? new AbortController().signal);
      await lease.close();
    },
    async open(options = {}) {
      const controller = new AbortController();
      const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
      const stat = await source.getattr({ signal });
      const seekable = stat.type === "file";
      const rights: DescriptorRight[] = ["stat"];
      if (options.access !== "write") rights.push("read");
      if (options.access !== undefined && options.access !== "read") rights.push("write");
      if (seekable) rights.push("seek");
      const lease = await handles.acquire(fd, rights, signal);
      let position = BigInt(lease.position ?? 0);
      let received = 0;
      let closing: Promise<void> | undefined;
      const run = <T>(offset: bigint, caller: FsOptions | undefined, action: (signal: AbortSignal) => Promise<T>): Promise<T> => {
        if (closing) return Promise.reject(new FsError("EBADF"));
        const operation = turn.then(async () => {
          const combined = caller?.signal ? AbortSignal.any([signal, caller.signal]) : signal;
          combined.throwIfAborted();
          if (offset < 0n || offset > BigInt(Number.MAX_SAFE_INTEGER)) throw new FsError("EINVAL");
          if (seekable) {
            if (!lease.seek) throw new FsError("ENOTSUP");
            await lease.seek(Number(offset), combined);
          } else if (offset !== position) throw new FsError("ESPIPE");
          return action(combined);
        });
        turn = operation.then(() => {}, () => {});
        return operation;
      };
      return {
        async fileInfo() { return { seekable }; },
        async seekEnd(caller) { if (!lease.stat) throw new FsError("ENOTSUP"); return (await lease.stat(caller?.signal ?? signal)).size; },
        read(offset, size, caller) { return run(offset, caller, async combined => {
          if (!lease.read) throw new FsError("EBADF");
          const result = await lease.read(size, combined);
          const bytes = result.done ? new Uint8Array() : result.value;
          if (!(bytes instanceof Uint8Array) || bytes.length > size) throw new FsError("EIO");
          if (bytes.length > maxInputBytes - received) failInputLimit();
          received += bytes.length;
          position = offset + BigInt(bytes.length);
          return bytes;
        }); },
        write(offset, bytes, caller) { return run(offset, caller, async combined => {
          if (!lease.write) throw new FsError("EBADF");
          const count = await lease.write(bytes, combined);
          if (!Number.isSafeInteger(count) || count < 0 || count > bytes.length) throw new FsError("EIO");
          position = offset + BigInt(count);
          return count;
        }); },
        release() {
          if (!closing) {
            controller.abort(new FsError("EBADF"));
            closing = turn.then(() => lease.close());
          }
          return closing;
        },
      };
    },
  };
  return source;
}

export function descriptorPath(target: string): number | undefined {
  if (target === "/dev/stdin") return 0;
  if (target === "/dev/stdout") return 1;
  if (target === "/dev/stderr") return 2;
  const name = target.startsWith("/dev/fd/") ? target.slice(8) : "";
  return name.length > 0 && [...name].every(character => character >= "0" && character <= "9") ? Number(name) : undefined;
}

/** Compare retained entries through the filesystem view that owns each inode. */
export async function sameDescriptorFile(fs: FuseFileSystem, io: Pick<IO, "descriptors">, left: string, right: string, signal: AbortSignal): Promise<boolean> {
  const retained: Awaited<ReturnType<typeof resolveFusePath>>[] = [];
  const inode = async (path: string) => {
    const number = descriptorPath(path);
    if (number !== undefined) {
      const descriptor = io.descriptors?.get(number);
      if (!descriptor || descriptor.closed || !descriptor.file) return undefined;
      await descriptor.file.getattr({ signal });
      const owner = descriptorFileSystems.get(descriptor.file);
      if (!owner) throw new FsError("ENOTSUP");
      return { fs: owner, ino: descriptor.file.ino };
    }
    const entry = await resolveFusePath(fs, path, { signal });
    retained.push(entry);
    return { fs, ino: entry.ino };
  };
  try {
    const first = await inode(left);
    const second = await inode(right);
    return first !== undefined && second !== undefined
      && await compareFuseInodes(first.fs, first.ino, second.fs, second.ino, { signal }) === true;
  } finally {
    for (const entry of retained) await entry.forget();
  }
}

/** File operands borrow the invocation's streams; closing an operand must not close its descriptor. */
export function descriptorFileSystem(fs: FuseFileSystem, io: Pick<IO, "stdin" | "stdout" | "stderr" | "descriptors" | "admittedHandles">, maxInputBytes: number, failInputLimit: () => never): FuseFileSystem {
  const defaults: readonly Descriptor[] = [{ input: io.stdin }, { output: io.stdout }, { output: io.stderr }];
  const descriptorNumber = (number: number): Descriptor | undefined => {
    const entry = io.descriptors ? io.descriptors.get(number) : defaults[number];
    return entry?.closed ? undefined : entry;
  };
  const sources = new WeakMap<Descriptor, FuseDescriptorSource>();
  const admitted = new Map<number, FuseDescriptorSource>();
  return createDeviceFuseFileSystem(fs, {
    keys: () => io.descriptors ? io.descriptors.keys() : defaults.keys(),
    get(number) {
    const entry = descriptorNumber(number);
    if (!entry) {
      if (!io.admittedHandles) return undefined;
      let source = admitted.get(number);
      if (!source) { source = admittedSource(io.admittedHandles, number, maxInputBytes, failInputLimit); admitted.set(number, source); }
      return source;
    }
    const existing = sources.get(entry);
    if (existing) return existing;
    const check = (options?: FsOptions): void => {
      options?.signal?.throwIfAborted();
      if (entry.closed) throw new FsError("EBADF");
    };
    const source: FuseDescriptorSource = {
      identity: entry,
      async getattr(options) {
        check(options);
        if (!entry.file) return { type: "character", size: 0n, mode: 0o020600 };
        return entry.file.getattr(options);
      },
      async access(mask, options) {
        check(options);
        if (mask & 1 || mask & 4 && !entry.input || mask & 2 && !entry.output) throw new FsError("EACCES");
      },
      async open(options = {}) {
        check(options);
        const access = options.access ?? "read";
        await source.access(access === "read" ? 4 : access === "write" ? 2 : 6, options);
        if (!entry.file && options.special !== "character") throw new FsError("ENOTSUP");
        const controller = new AbortController();
        const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
        let iterator: ReturnType<typeof readBytes> | undefined;
        let pendingBytes = new Uint8Array();
        let position = 0n;
        let received = 0;
        let turn = Promise.resolve();
        let closing: Promise<void> | undefined;
        return {
          async setattr(changes: FuseAttributes, options?: FsOptions) {
            check(options);
            signal.throwIfAborted();
            if (!entry.file) throw new FsError("ENOTSUP");
            return entry.file.setattr(changes, options);
          },
          async fileInfo(options) { check(options); return { seekable: false, appendPosition: (await entry.file?.fileInfo(options))?.appendPosition ?? false }; },
          async probeRead(options) {
            check(options);
            signal.throwIfAborted();
            const readiness = entry.input instanceof ShellInput ? entry.input.probeRead().readiness : "unknown";
            return readiness;
          },
          read(offset, size, readOptions = {}) {
            const reading = turn.then(async () => {
              check(readOptions);
              signal.throwIfAborted();
              if (closing || !entry.input) throw new FsError("EBADF");
              if (offset !== position) throw new FsError("ESPIPE");
              if (!size) return new Uint8Array();
              const abort = (): void => controller.abort(readOptions.signal!.reason);
              readOptions.signal?.addEventListener("abort", abort, { once: true });
              try {
                if (entry.input instanceof ShellInput) {
                  // Consume only returned bytes from the descriptor's shared cursor.
                  // Closing this operand leaves its suffix for stdin and other aliases.
                  let pulls = 0;
                  for (;;) {
                    if (++pulls % 128 === 0) await yieldTurn(signal);
                    const next = await entry.input.readAvailable(Math.min(size, 65536), signal);
                    check(readOptions);
                    signal.throwIfAborted();
                    if (next.done) return new Uint8Array();
                    if (!next.value.length) continue;
                    if (next.value.length > maxInputBytes - received) failInputLimit();
                    received += next.value.length;
                    position += BigInt(next.value.length);
                    return next.value;
                  }
                }
                iterator ??= readBytes(entry.input, signal);
                while (!pendingBytes.length) {
                  const next = await iterator.next();
                  check(readOptions);
                  signal.throwIfAborted();
                  if (next.done) return new Uint8Array();
                  if (next.value.length > maxInputBytes - received) failInputLimit();
                  received += next.value.length;
                  pendingBytes = new Uint8Array(next.value);
                }
                const length = Math.min(size, pendingBytes.length, 65536);
                const bytes = pendingBytes.slice(0, length);
                pendingBytes = pendingBytes.subarray(length);
                position += BigInt(length);
                return bytes;
              } finally { readOptions.signal?.removeEventListener("abort", abort); }
            });
            turn = reading.then(() => {}, () => {});
            return reading;
          },
          write(offset, bytes, writeOptions = {}) {
            const writing = turn.then(async () => {
              check(writeOptions);
              signal.throwIfAborted();
              if (closing || !entry.output) throw new FsError("EBADF");
              if (offset !== position) throw new FsError("ESPIPE");
              const combined = writeOptions.signal ? AbortSignal.any([signal, writeOptions.signal]) : signal;
              await writeBytes(entry.output, bytes, combined);
              position += BigInt(bytes.byteLength);
              return bytes.byteLength;
            });
            turn = writing.then(() => {}, () => {});
            return writing;
          },
          append(bytes, writeOptions = {}) {
            const writing = turn.then(async () => {
              check(writeOptions);
              signal.throwIfAborted();
              if (closing || !entry.output) throw new FsError("EBADF");
              const combined = writeOptions.signal ? AbortSignal.any([signal, writeOptions.signal]) : signal;
              if (entry.file) {
                const receipt = await entry.file.append(bytes, { signal: combined });
                position = receipt.position ?? position + BigInt(receipt.count);
                return receipt;
              }
              await writeBytes(entry.output, bytes, combined);
              position += BigInt(bytes.byteLength);
              return { count: bytes.byteLength };
            });
            turn = writing.then(() => {}, () => {});
            return writing;
          },
          release() {
            return closing ??= (async () => {
              controller.abort(new FsError("EBADF"));
              await turn;
              pendingBytes = new Uint8Array();
              await iterator?.return(undefined);
            })();
          },
        };
      },
    };
    sources.set(entry, source);
    return source;
    },
  });
}
