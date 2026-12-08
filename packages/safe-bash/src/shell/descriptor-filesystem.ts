import { FsError, normalizePath, type FileSystem, type FileSystemCapabilities, type FsOptions } from "../contracts/index.js";
import { collectBytes, pipeBytes, readBytes, writeBytes } from "../contracts/io.js";
import { budgetedFileOutput } from "../contracts/filesystem-output-budget.js";
import { createDeviceFuseFileSystem, registerEntryView, type FuseDescriptorSource } from "@poe-code/safe-fs/runtime-core";
import type { Descriptor, IO } from "./runtime.js";
import { ShellInput } from "./input.js";
import { yieldTurn } from "../contracts/yield.js";

export function descriptorPath(target: string): number | undefined {
  if (target === "/dev/stdin") return 0;
  if (target === "/dev/stdout") return 1;
  if (target === "/dev/stderr") return 2;
  const name = target.startsWith("/dev/fd/") ? target.slice(8) : "";
  return name.length > 0 && [...name].every(character => character >= "0" && character <= "9") ? Number(name) : undefined;
}

/** File operands borrow the invocation's streams; closing an operand must not close its descriptor. */
export function descriptorFileSystem(fs: FileSystem, io: Pick<IO, "stdin" | "stdout" | "stderr" | "descriptors">, maxInputBytes: number, failInputLimit: () => never): FileSystem {
  const defaults: readonly Descriptor[] = [{ input: io.stdin }, { output: io.stdout }, { output: io.stderr }];
  const descriptorNumber = (number: number): Descriptor | undefined => {
    const entry = io.descriptors ? io.descriptors.get(number) : defaults[number];
    return entry?.closed ? undefined : entry;
  };
  const descriptor = (path: string, options?: FsOptions): Descriptor | undefined => {
    options?.signal?.throwIfAborted();
    const number = descriptorPath(normalizePath(path));
    if (number === undefined) return undefined;
    const entry = descriptorNumber(number);
    if (!entry || entry.closed) throw new FsError("ENOENT", { path });
    return entry;
  };
  const input = (entry: Descriptor, path: string) => {
    if (!entry.input) throw new FsError("EBADF", { path, syscall: "read" });
    return entry.input;
  };
  const output = (entry: Descriptor, path: string, flag?: string) => {
    if (flag === "wx" || flag === "ax") throw new FsError("EEXIST", { path });
    if (!entry.output) throw new FsError("EBADF", { path, syscall: "write" });
    return entry.output;
  };
  const capabilities: FileSystemCapabilities = {
    readOnly: false, read: true, write: true, append: true, stat: true, access: true, realpath: true,
    streamingRead: true, streamingWrite: true, streamingAppend: true, descriptorWriteStream: true,
    exclusiveCreate: true, open: false, retainedRead: false, retainedResize: false,
  };
  const overrides: Partial<FileSystem> = {
    async capabilitiesFor(path, options) {
      return descriptor(path, options) ? capabilities : await fs.capabilitiesFor?.(path, options) ?? fs.capabilities;
    },
    async readFile(path, options) {
      const entry = descriptor(path, options);
      if (!entry) return fs.readFile(path, options);
      return collectBytes(input(entry, path), { ...options, maxBytes: Math.min(options?.maxBytes ?? Infinity, maxInputBytes) });
    },
    readStream(path, options) {
      const entry = descriptor(path, options);
      if (!entry) {
        if (fs.readStream) return fs.readStream(path, options);
        throw new FsError("ENOTSUP", { path, syscall: "readStream" });
      }
      if (options?.start || options?.endExclusive !== undefined) throw new FsError("ESPIPE", { path, syscall: "readStream" });
      return readBytes(input(entry, path), options?.signal);
    },
    async writeFile(path, bytes, options) {
      const entry = descriptor(path, options);
      if (!entry) return fs.writeFile(path, bytes, options);
      await writeBytes(output(entry, path, options?.flag), bytes, options?.signal);
    },
    async appendFile(path, bytes, options) {
      const entry = descriptor(path, options);
      if (!entry) return fs.appendFile(path, bytes, options);
      await writeBytes(output(entry, path), bytes, options?.signal);
    },
    async writeStream(path, source, options) {
      const entry = descriptor(path, options);
      if (!entry) {
        if (fs.writeStream) return fs.writeStream(path, source, options);
        throw new FsError("ENOTSUP", { path, syscall: "writeStream" });
      }
      await pipeBytes(source, output(entry, path, options?.flag), options?.signal);
    },
    async stat(path, options) {
      const entry = descriptor(path, options);
      if (!entry) return fs.stat(path, options);
      if (entry.file) return entry.file.stat(options);
      return { type: "character", size: 0, mode: 0o020600, mtimeMs: 0, atimeMs: 0, ctimeMs: 0 };
    },
    async access(path, mode = 0, options) {
      const entry = descriptor(path, options);
      if (!entry) return fs.access(path, mode, options);
      if (mode & 1 || mode & 4 && !entry.input || mode & 2 && !entry.output) throw new FsError("EACCES", { path });
    },
    async realpath(path, options) {
      return descriptor(path, options) ? normalizePath(path) : fs.realpath(path, options);
    },
  };
  const sources = new WeakMap<Descriptor, FuseDescriptorSource>();
  const backing = fs.fuse;
  const fuse = backing && createDeviceFuseFileSystem(backing, {
    keys: () => io.descriptors ? io.descriptors.keys() : defaults.keys(),
    get(number) {
    const entry = descriptorNumber(number);
    if (!entry) return undefined;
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
        const stat = await entry.file.stat(options);
        check(options);
        if (!Number.isSafeInteger(stat.size) || stat.size < 0) throw new FsError("EINVAL");
        return { type: stat.type, size: BigInt(stat.size), mode: stat.mode,
          ...(stat.uid === undefined ? {} : { uid: stat.uid }),
          ...(stat.gid === undefined ? {} : { gid: stat.gid }) };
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
  const methods = new Map<PropertyKey, { raw: unknown; bound: unknown }>();
  const view = new Proxy(Object.create(fs) as FileSystem, {
    set(_target, key, value) {
      methods.delete(key);
      return Reflect.set(fs, key, value, fs);
    },
    get(_target, key) {
      if (key === "fuse") return fuse;
      if (key === budgetedFileOutput) return (path: string) => descriptorPath(normalizePath(path)) !== undefined;
      if (Object.hasOwn(overrides, key)) {
        const override = Reflect.get(overrides, key);
        if (typeof override !== "function") return override;
        const cached = methods.get(key);
        if (cached) return cached.bound;
        const bound = (...args: unknown[]) => Reflect.apply(override, overrides, args);
        methods.set(key, { raw: undefined, bound });
        return bound;
      }
      const value: unknown = Reflect.get(fs, key, fs);
      if (typeof value !== "function") return value;
      const cached = methods.get(key);
      if (cached && cached.raw === value) return cached.bound;
      const bound = value.bind(fs);
      methods.set(key, { raw: value, bound });
      return bound;
    },
  });
  registerEntryView(view, async (path, options) => descriptor(path, options)
    ? { filesystem: view, path, stat: await overrides.stat!(path, options) }
    : { filesystem: fs, path });
  return view;
}
