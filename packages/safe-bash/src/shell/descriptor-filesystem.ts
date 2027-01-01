import { createOutputOperation, FsError, type FuseAttributes, type FuseFileSystem, type FsOptions } from "../contracts/index.js";
import { readBytes, writeBytes } from "../contracts/io.js";
import { compareFuseInodes, createDeviceFuseFileSystem, resolveFusePath, type FuseDescriptorSource } from "@poe-code/safe-fs/runtime-core";
import type { Descriptor, IO } from "./runtime.js";
import { ShellInput } from "./input.js";
import { yieldTurn } from "../contracts/yield.js";
import { createAdmittedFuseSource } from "../contracts/command.js";
import type { BytePath } from "@poe-code/safe-fs/contracts";

export const descriptorFileSystems = new WeakMap<NonNullable<Descriptor["file"]>, FuseFileSystem>();

export function descriptorPath(path: string | BytePath): number | undefined {
  const target = typeof path === "string" ? path : new TextDecoder("utf-8", { ignoreBOM: true }).decode(path.bytes());
  if (target === "/dev/stdin") return 0;
  if (target === "/dev/stdout") return 1;
  if (target === "/dev/stderr") return 2;
  const name = target.startsWith("/dev/fd/") ? target.slice(8) : "";
  return name.length > 0 && [...name].every(character => character >= "0" && character <= "9") ? Number(name) : undefined;
}

/** Compare retained entries through the filesystem view that owns each inode. */
export async function sameDescriptorFile(fs: FuseFileSystem, io: Pick<IO, "descriptors">, left: string | BytePath, right: string | BytePath, signal: AbortSignal): Promise<boolean> {
  const retained: Awaited<ReturnType<typeof resolveFusePath>>[] = [];
  const inode = async (path: string | BytePath) => {
    const number = descriptorPath(path);
    if (number !== undefined) {
      const descriptor = io.descriptors?.get(number);
      if (!descriptor || descriptor.closed || !descriptor.file) return undefined;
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
export function descriptorFileSystem(fs: FuseFileSystem, io: Pick<IO, "stdin" | "stdout" | "stderr" | "descriptors" | "admittedHandles">, maxInputBytes: number, failInputLimit: () => never, cleanupFailures: unknown[]): FuseFileSystem {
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
      if (!source) { source = createAdmittedFuseSource(io.admittedHandles, number, maxInputBytes, failInputLimit, cleanupFailures); admitted.set(number, source); }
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
        if (!entry.file) {
          if (options?.expected !== undefined) throw new FsError("ENOTSUP");
          // Shell-owned streams have synthetic metadata, just like /dev/null.
          // Wasm fstat needs these fields even though the stream is not a file.
          return { type: "character", size: 0n, mode: 0o020600,
            uid: 0, gid: 0, nlink: 1n, rdevMajor: 0n, rdevMinor: 0n,
            atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n };
        }
        return entry.file.getattr(options);
      },
      async access(mask, options) {
        check(options);
        if (options?.synchronization !== undefined) throw new FsError("ENOTSUP");
        if (mask & 1 || mask & 4 && !entry.input || mask & 2 && !entry.output) throw new FsError("EACCES");
      },
      async open(options = {}) {
        check(options);
        if (options.synchronization !== undefined) throw new FsError("ENOTSUP");
        const access = options.access ?? "read";
        await source.access(access === "read" ? 4 : access === "write" ? 2 : 6, options);
        if (!entry.file && options.special !== "character") throw new FsError("ENOTSUP");
        const controller = new AbortController();
        const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
        // A borrowed output reports failure to its command without cancelling sibling outputs.
        const output = access !== "read" && entry.output ? createOutputOperation({ signal }, entry.output) : undefined;
        let iterator: ReturnType<typeof readBytes> | undefined;
        let pendingBytes = new Uint8Array();
        let position = 0n;
        let received = 0;
        let turn = Promise.resolve();
        let closing: Promise<void> | undefined;
        return {
          getattr: source.getattr,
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
              if (closing || !output) throw new FsError("EBADF");
              if (offset !== position) throw new FsError("ESPIPE");
              const combined = writeOptions.signal ? AbortSignal.any([signal, writeOptions.signal]) : signal;
              await writeBytes(output.output, bytes, combined);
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
              if (closing || !output) throw new FsError("EBADF");
              const combined = writeOptions.signal ? AbortSignal.any([signal, writeOptions.signal]) : signal;
              if (entry.file) {
                const receipt = await entry.file.append(bytes, { signal: combined });
                position = receipt.position ?? position + BigInt(receipt.count);
                return receipt;
              }
              await writeBytes(output.output, bytes, combined);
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
              try { await iterator?.return(undefined); }
              finally { await output?.close(); }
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
