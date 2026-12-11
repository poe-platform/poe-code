import type { FsOptions, MkdirOptions } from "../contracts/filesystem.js";
import type { FuseCreatedEntry, FuseFileSystem, FuseStat, ResolvedFusePath } from "../contracts/fuse.js";
import { finishCleanup } from "../contracts/cleanup.js";
import { composeAbortSignals } from "../contracts/abort.js";
import { FsError, toFsError } from "../contracts/errors.js";
import { readFuseDirectory, readFuseFile, writeFuseFile, statFusePath, accessFusePath, realpathFusePath, resolveFusePath, resolveFusePublicationTarget, openFuseFile } from "../fs/fuse-runtime.js";
import { resolveFuseParent, mkdirFusePath, removeFusePath, rmdirFusePath, renameFusePath, linkFusePath, symlinkFusePath, setattrFusePath } from "../fs/fuse-path-mutations.js";
import { BytePath } from "../contracts/object.js";
import { compareFuseInodes } from "../fs/fuse-identity.js";
import { rootFuseFileSystem } from "../fs/fuse-rooted.js";
import { bridgeDirent, bridgeStats } from "./stats.js";
import { booleanValue, checkSignal, onlyKeys, record, withSignal } from "./values.js";
import { assertBridgePath, relativeBridgePath } from "./confinement.js";
import type {
  BridgePrimitives, BufferEncodingOption, FsBridgeCodec, FsBridgeDirent, FsBridgeEncoding,
  FsBridgeStats, MakeDirectoryOptions, Mode, ObjectEncodingOptions, StatOptions
} from "./types.js";

type Encoding = FsBridgeEncoding | "buffer";
type ReadOptions = ObjectEncodingOptions & { flag?: string | number | undefined; signal?: AbortSignal | undefined };
type DirectoryOptions = { encoding?: Encoding | null | undefined; recursive?: boolean | undefined; withFileTypes?: boolean | undefined };

function fsError(code: string, syscall: string, path?: string): Error {
  return Object.assign(new Error(`${code}: ${syscall}${path === undefined ? "" : ` '${path}'`}`), {
    code,
    syscall,
    ...(path === undefined ? {} : { path }),
  });
}

function unsupported(operation: string): never {
  throw fsError("ENOTSUP", operation);
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function childPath(parent: string, name: string): string {
  return `${parent.replace(/\/$/u, "")}/${name}`;
}

function optionsRecord(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  const options = value == null ? {} : typeof value === "string" ? { encoding: value } : record(value, "options");
  onlyKeys(options, allowed);
  return options;
}

function modeValue(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = typeof value === "string" && /^[0-7]+$/u.test(value) ? Number.parseInt(value, 8) : value;
  if (typeof parsed !== "number" || !Number.isInteger(parsed) || parsed < 0 || parsed > 0o7777) {
    throw new TypeError("Invalid file mode");
  }
  return parsed;
}

function timeValue(value: unknown): number {
  const number = value instanceof Date ? value.getTime() : Number(value) * 1000;
  if ((typeof value !== "string" && typeof value !== "number" && !(value instanceof Date)) || !Number.isFinite(number)) {
    throw new TypeError("Invalid timestamp");
  }
  return number;
}

export class FileSystemBridge<Binary extends Uint8Array> {
  static getProvider(bridge: object): FuseFileSystem | undefined {
    return #fs in bridge ? bridge.#fs : undefined;
  }

  readonly #fs: FuseFileSystem;
  readonly #cwd: string;
  readonly #root: string;
  readonly #signal: AbortSignal | undefined;
  readonly #readFileMaxBytes: number | undefined;
  readonly #reserveReadFile: (() => () => void) | undefined;

  readonly #primitives: BridgePrimitives<Binary>;
  readonly #codec: FsBridgeCodec;

  constructor(fs: FuseFileSystem, options: { readonly cwd?: string; readonly root?: string; readonly signal?: AbortSignal; readonly readFileMaxBytes?: number; readonly reserveReadFile?: () => () => void }, primitives: BridgePrimitives<Binary>) {
    if (fs === undefined) throw new TypeError("An explicit filesystem is required");
    const cwd = options.cwd ?? "/";
    if (!primitives.paths.isAbsolute(cwd) || cwd.includes("\0")) throw new TypeError("cwd must be an absolute virtual path");
    const codec = primitives.codec;
    if (codec === undefined || codec === null || typeof codec.isEncoding !== "function" || typeof codec.encode !== "function" || typeof codec.decode !== "function") {
      throw new TypeError("An explicit filesystem codec is required");
    }
    this.#primitives = primitives;
    this.#codec = Object.freeze({
      isEncoding: codec.isEncoding.bind(codec),
      encode: codec.encode.bind(codec),
      decode: codec.decode.bind(codec)
    });
    this.#fs = fs;
    this.#cwd = primitives.paths.resolve("/", cwd);
    this.#root = primitives.paths.resolve("/", options.root ?? cwd);
    assertBridgePath(this.#root, this.#cwd);
    this.#signal = options.signal;
    const maximum = options.readFileMaxBytes;
    if (maximum !== undefined && maximum !== Infinity && (!Number.isSafeInteger(maximum) || maximum < 0)) throw new TypeError("Invalid readFileMaxBytes");
    this.#readFileMaxBytes = maximum;
    if (options.reserveReadFile !== undefined && typeof options.reserveReadFile !== "function") throw new TypeError("Invalid reserveReadFile");
    this.#reserveReadFile = options.reserveReadFile;
  }

  #encoding(value: unknown, fallback: Encoding, names = false): string {
    const selected = value == null ? fallback : value;
    if (typeof selected !== "string" || (selected !== "buffer" && !this.#codec.isEncoding(selected)) || (names && !this.#codec.isEncoding("utf8"))) {
      throw new TypeError("Invalid encoding");
    }
    return selected;
  }

  #textBytes(value: string): Binary {
    return this.#primitives.copyBytes(this.#codec.encode(value, "utf8"));
  }

  #path(value: unknown): string {
    const path = this.#primitives.pathValue === undefined ? value : this.#primitives.pathValue(value);
    if (typeof path !== "string" || path.includes("\0")) throw new TypeError("Expected a path without NUL bytes; file handles are unsupported");
    if (path.length === 0) throw fsError("ENOENT", "path", path);
    checkSignal(this.#signal);
    const absolute = this.#primitives.paths.isAbsolute(path) ? path : childPath(this.#cwd, path);
    assertBridgePath(this.#root, absolute);
    return absolute;
  }

  async #call<Value>(
    paths: readonly unknown[],
    operation: (options: FsOptions, resolved: readonly string[], fs: FuseFileSystem) => Promise<Value>,
    signal?: unknown,
    noFollow: readonly number[] = [],
    createRoot?: MkdirOptions
  ): Promise<Value> {
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError("Invalid AbortSignal");
    const signalScope = signal !== undefined && this.#signal !== undefined && signal !== this.#signal
      ? composeAbortSignals([signal, this.#signal]) : undefined;
    const combined = signalScope?.signal ?? signal ?? this.#signal;
    try {
      checkSignal(combined);
      const options = combined === undefined ? {} : { signal: combined };
      return await withSignal(combined, async () => {
        const absolute = paths.map((path) => this.#path(path));
        if (this.#root === '/') return operation(options, absolute, this.#fs);
        let root: ResolvedFusePath;
        try { root = await resolveFusePath(this.#fs, this.#root, options); }
        catch (error) {
          if (createRoot === undefined || !hasCode(error, 'ENOENT')) throw error;
          const parent = await resolveFuseParent(this.#fs, this.#root, options).catch(error => {
            if (hasCode(error, 'ENOENT')) throw new FsError('EACCES');
            throw error;
          });
          try {
            const canonical = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(parent.canonicalPath.bytes());
            if (canonical !== this.#primitives.paths.dirname(this.#root)) throw new FsError('EACCES');
            if (!this.#fs.mkdir) throw new FsError('ENOTSUP');
            const entry = await this.#fs.mkdir(parent.ino, parent.name, createRoot.mode, options);
            root = { ...entry,
              ancestors: [...parent.ancestors, { parent: parent.ino, name: parent.name, ino: entry.ino }],
              canonicalPath: new BytePath(new TextEncoder().encode(this.#root)),
              forget: async () => { try { await this.#fs.forget(entry.ino, 1); } finally { await parent.forget(); } }
            };
          } catch (error) { await parent.forget().catch(() => {}); throw error; }
        }
        let failed = false;
        try {
          if (new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(root.canonicalPath.bytes()) !== this.#root)
            throw new FsError('EACCES');
          const fs = rootFuseFileSystem(this.#fs, root);
          const resolved = absolute.map(path => relativeBridgePath(this.#root, path));
          for (let index = 0; index < resolved.length; index++) {
            try {
              const entry = await resolveFusePath(fs, resolved[index]!, { ...options, followFinal: !noFollow.includes(index) });
              await entry.forget();
            } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
          }
          checkSignal(combined);
          return await operation(options, resolved, fs);
        } catch (error) { failed = true; throw error; }
        finally { await root.forget().catch(error => { if (!failed) throw error; }); }
      });
    } finally {
      signalScope?.dispose();
    }
  }

  readFile(path: unknown, options?: { encoding?: null | undefined; flag?: string | number | undefined; signal?: AbortSignal | undefined } | null): Promise<Binary>;
  readFile(path: unknown, options: FsBridgeEncoding | (ReadOptions & { encoding: FsBridgeEncoding })): Promise<string>;
  readFile(path: unknown, options?: ReadOptions | FsBridgeEncoding | null): Promise<string | Binary>;
  async readFile(path: unknown, value?: unknown): Promise<string | Binary> {
    const options = optionsRecord(value, ["encoding", "flag", "signal"]);
    if (options.flag !== undefined && options.flag !== "r") unsupported("readFile flag");
    if (options.encoding === "buffer") throw new TypeError("Invalid read encoding");
    const codec = this.#encoding(options.encoding, "buffer");
    const maxBytes = this.#readFileMaxBytes;
    const release = this.#reserveReadFile?.();
    let pending: Promise<Uint8Array> | undefined;
    try {
      const bytes = await this.#call([path], (signal, resolved, fs) => {
        const readOptions = { ...signal, ...(maxBytes === undefined ? {} : { maxBytes }) };
        pending = readFuseFile(fs, resolved[0]!, readOptions).catch(error => {
            if (error instanceof FsError && !(signal.signal?.aborted && error === signal.signal.reason)) {
              throw toFsError(error, { syscall: "readFile", path: typeof path === "string" ? path : resolved[0]! });
            }
            throw error;
          });
        return pending;
      }, options.signal);
      if (maxBytes !== undefined && bytes.byteLength > maxBytes) throw fsError("EFBIG", "readFile");
      return codec === "buffer" ? this.#primitives.copyBytes(bytes) : this.#codec.decode(bytes, codec);
    } finally {
      // Cancellation may reject #call before a backend acknowledges it. Keep
      // its reservation until the actual read settles, as well as through decode.
      if (release !== undefined) {
        if (pending === undefined) release();
        else void pending.then(release, release);
      }
    }
  }

  async #write(path: unknown, data: unknown, value: unknown, fallback: "w" | "a"): Promise<void> {
    const options = optionsRecord(value, ["encoding", "flag", "mode", "flush", "signal"]);
    if (booleanValue(options.flush)) unsupported("writeFile flush");
    const codec = this.#encoding(options.encoding, "utf8");
    if (codec === "buffer") throw new TypeError("Invalid write encoding");
    const flag = options.flag ?? fallback;
    if (flag !== "w" && flag !== "wx" && flag !== "a" && flag !== "ax") unsupported("writeFile flag");
    const creation = options.mode === undefined ? {} : { mode: modeValue(options.mode, 0o666) };
    let bytes: Uint8Array;
    if (typeof data === "string") bytes = this.#primitives.copyBytes(this.#codec.encode(data, codec));
    else if (ArrayBuffer.isView(data)) bytes = this.#primitives.copyBytes(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    else throw new TypeError("writeFile accepts a string or ArrayBuffer view; streams and file handles are unsupported");
    await this.#call([path], (signal, resolved, fs) => {
      return writeFuseFile(fs, resolved[0]!, bytes, { ...signal, flag, ...creation }).catch(error => {
          if (error instanceof FsError && !(signal.signal?.aborted && error === signal.signal.reason)) {
            throw toFsError(error, { syscall: "writeFile", path: typeof path === "string" ? path : resolved[0]! });
          }
          throw error;
        });
    }, options.signal);
  }

  async writeFile(path: unknown, data: unknown, options?: unknown): Promise<void> {
    await this.#write(path, data, options, "w");
  }

  async appendFile(path: unknown, data: unknown, options?: unknown): Promise<void> {
    await this.#write(path, data, options, "a");
  }

  stat(path: unknown, options?: StatOptions & { bigint?: false | undefined }): Promise<FsBridgeStats>;
  stat(path: unknown, options: StatOptions & { bigint: true }): Promise<never>;
  stat(path: unknown, options?: StatOptions): Promise<FsBridgeStats>;
  async stat(path: unknown, value?: unknown): Promise<FsBridgeStats> {
    const options = optionsRecord(value, ["bigint"]);
    if (booleanValue(options.bigint)) unsupported("stat bigint");
    return bridgeStats(await this.#call([path], (signal, resolved, fs) => statFusePath(fs, resolved[0]!, signal)));
  }

  lstat(path: unknown, options?: StatOptions & { bigint?: false | undefined }): Promise<FsBridgeStats>;
  lstat(path: unknown, options: StatOptions & { bigint: true }): Promise<never>;
  lstat(path: unknown, options?: StatOptions): Promise<FsBridgeStats>;
  async lstat(path: unknown, value?: unknown): Promise<FsBridgeStats> {
    const options = optionsRecord(value, ["bigint"]);
    if (booleanValue(options.bigint)) unsupported("lstat bigint");
    return bridgeStats(await this.#call([path], (signal, resolved, fs) => statFusePath(fs, resolved[0]!, { ...signal, followFinal: false }), undefined, [0]));
  }

  readdir(path: unknown, options?: FsBridgeEncoding | (ObjectEncodingOptions & { withFileTypes?: false | undefined; recursive?: boolean | undefined }) | null): Promise<string[]>;
  readdir(path: unknown, options: "buffer" | (DirectoryOptions & { encoding: "buffer"; withFileTypes?: false | undefined })): Promise<Binary[]>;
  readdir(path: unknown, options: ObjectEncodingOptions & { withFileTypes: true; recursive?: boolean | undefined }): Promise<FsBridgeDirent[]>;
  readdir(path: unknown, options: DirectoryOptions & { encoding: "buffer"; withFileTypes: true }): Promise<FsBridgeDirent<Binary>[]>;
  async readdir(path: unknown, value?: unknown): Promise<string[] | Binary[] | FsBridgeDirent[] | FsBridgeDirent<Binary>[]> {
    const options = optionsRecord(value, ["encoding", "withFileTypes", "recursive"]);
    const codec = this.#encoding(options.encoding, "utf8", true);
    const withFileTypes = booleanValue(options.withFileTypes);
    const recursive = booleanValue(options.recursive);
    const root = this.#path(path);
    const entries: { name: Uint8Array; parentPath: string; relative: Uint8Array; type: FuseStat["type"] }[] = [];
    const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const decode = (bytes: Uint8Array, encoding: string): string => {
      if (["utf8", "utf-8"].includes(encoding.toLowerCase())) {
        try { utf8.decode(bytes); }
        catch { throw new FsError("ENOTSUP", { syscall: "readdir", path: root, message: "directory name is not UTF-8" }); }
      }
      return this.#codec.decode(bytes, encoding);
    };
    const pending = [root];
    while (pending.length > 0) {
      const directory = pending.shift();
      if (directory === undefined) break;
      const children = await this.#call([directory], (signal, resolved, fs) => readFuseDirectory(fs, resolved[0]!, signal));
      const prefix = this.#primitives.paths.relative(root, directory);
      const prefixBytes = this.#textBytes(prefix === "" ? "" : prefix + "/");
      for (const entry of children) {
        const relative = new Uint8Array(prefixBytes.length + entry.name.length);
        relative.set(prefixBytes);
        relative.set(entry.name, prefixBytes.length);
        entries.push({ name: entry.name, type: entry.type, parentPath: directory, relative });
        if (recursive && entry.type === "directory") pending.push(childPath(directory, decode(entry.name, "utf8")));
      }
    }
    if (withFileTypes) {
      return codec === "buffer"
        ? entries.map((entry) => bridgeDirent(this.#primitives.copyBytes(entry.name), entry.parentPath, entry.type))
        : entries.map((entry) => bridgeDirent(decode(entry.name, codec), entry.parentPath, entry.type));
    }
    return codec === "buffer"
      ? entries.map((entry) => this.#primitives.copyBytes(entry.relative))
      : entries.map((entry) => decode(entry.relative, codec));
  }

  mkdir(path: unknown, options: MakeDirectoryOptions & { recursive: true }): Promise<string | undefined>;
  mkdir(path: unknown, options?: Mode | (MakeDirectoryOptions & { recursive?: false | undefined }) | null): Promise<void>;
  mkdir(path: unknown, options?: Mode | MakeDirectoryOptions | null): Promise<string | undefined>;
  async mkdir(path: unknown, value?: unknown): Promise<string | void> {
    const options = typeof value === "number" || typeof value === "string" ? { mode: value } : optionsRecord(value, ["mode", "recursive"]);
    const creation = options.mode === undefined ? {} : { mode: modeValue(options.mode, 0o777) };
    const recursive = booleanValue(options.recursive);
    const target = this.#path(path);
    let firstCreated: string | undefined;
    if (recursive) {
      let candidate = target;
      while (true) {
        try {
          await this.#call([candidate], (signal, resolved, fs) => statFusePath(fs, resolved[0]!, signal));
          break;
        } catch (error) {
          if (!hasCode(error, "ENOENT")) throw error;
          firstCreated = candidate;
          if (candidate === this.#root) break;
          const parent = this.#primitives.paths.dirname(candidate);
          if (parent === candidate) break;
          candidate = parent;
        }
      }
    }
    await this.#call([target], (signal, resolved, fs) => mkdirFusePath(fs, resolved[0]!, { ...signal, ...creation, recursive }), undefined, [], recursive ? creation : undefined);
    return firstCreated;
  }

  async access(path: unknown, mode = 0): Promise<void> {
    if (!Number.isInteger(mode) || mode < 0 || mode > 7) throw new TypeError("Invalid access mode");
    await this.#call([path], (signal, resolved, fs) => accessFusePath(fs, resolved[0]!, mode, signal));
  }

  async unlink(path: unknown): Promise<void> {
    await this.#call([path], (signal, resolved, fs) => removeFusePath(fs, resolved[0]!, signal), undefined, [0]);
  }

  async rm(path: unknown, value?: unknown): Promise<void> {
    const options = optionsRecord(value, ["force", "recursive", "maxRetries", "retryDelay"]);
    if (options.maxRetries !== undefined && options.maxRetries !== 0) unsupported("rm retries");
    if (options.retryDelay !== undefined) unsupported("rm retryDelay");
    const recursive = booleanValue(options.recursive);
    const force = booleanValue(options.force);
    await this.#call([path], (signal, resolved, fs) => removeFusePath(fs, resolved[0]!, { ...signal, recursive, force }), undefined, [0]);
  }

  async rmdir(path: unknown, value?: unknown): Promise<void> {
    const options = optionsRecord(value, ["recursive", "maxRetries", "retryDelay"]);
    if (!booleanValue(options.recursive)) {
      if (options.maxRetries !== undefined && options.maxRetries !== 0) unsupported("rmdir retries");
      if (options.retryDelay !== undefined) unsupported("rmdir retryDelay");
      await this.#call([path], (signal, resolved, fs) => rmdirFusePath(fs, resolved[0]!, signal), undefined, [0]);
    } else {
      const stat = await this.lstat(path);
      if (!stat.isDirectory()) throw fsError("ENOTDIR", "rmdir", this.#path(path));
      await this.rm(path, options);
    }
  }

  async rename(source: unknown, destination: unknown): Promise<void> {
    try {
      await this.#call([source, destination], (signal, resolved, fs) => renameFusePath(fs, resolved[0]!, resolved[1]!, signal), undefined, [0, 1]);
    } catch (error) {
      if (error instanceof FsError && !(this.#signal?.aborted && error === this.#signal.reason))
        throw toFsError(error, { syscall: "rename", path: typeof source === "string" ? source : this.#path(source), dest: typeof destination === "string" ? destination : this.#path(destination) });
      throw error;
    }
  }

  async copyFile(source: unknown, destination: unknown, mode = 0): Promise<void> {
    if (mode !== 0 && mode !== 1) unsupported("copyFile mode");
    await this.#copyFile(source, destination, mode);
  }

  async #copyFile(source: unknown, destination: unknown, mode: number, cp?: { force: boolean; errorOnExist: boolean }): Promise<void> {
    await this.#call([source, destination], async (signal, resolved, fs) => {
      if (!fs.write || !fs.setattr) unsupported('copyFile');
      if (cp === undefined && mode === 0) {
        const sourceEntry = await resolveFusePath(fs, resolved[0]!, signal);
        let target: Awaited<ReturnType<typeof resolveFusePublicationTarget>> | undefined;
        let failed = false;
        try {
          if (sourceEntry.attr.type === 'file' && !resolved[1]!.endsWith('/')) {
            if (sourceEntry.attr.permissions !== false) {
              const access = fs.access;
              signal.signal?.throwIfAborted();
              await access.call(fs, sourceEntry.ino, 4, signal);
            }
            target = await resolveFusePublicationTarget(fs, resolved[1]!, signal);
            if (target.entry?.attr.type === 'file') {
              const same = await compareFuseInodes(fs, sourceEntry.ino, fs, target.entry.ino, signal);
              if (same !== false) throw new FsError(same ? 'EINVAL' : 'ENOTSUP');
            }
          }
        } catch (error) { failed = true; throw error; }
        finally {
          await finishCleanup(async () => {
            const results = await Promise.allSettled([sourceEntry.forget(), target?.forget()]);
            const failure = results.find(result => result.status === 'rejected');
            if (failure?.status === 'rejected') throw failure.reason;
          }, failed);
        }
      }
      const input = await openFuseFile(fs, resolved[0]!, { ...signal, flag: 'r' }).catch(async error => {
        if (!(error instanceof FsError && error.code === 'EISDIR')
          || (await statFusePath(fs, resolved[0]!, signal)).type !== 'directory') throw error;
      });
      let output: Awaited<ReturnType<typeof openFuseFile>> | FuseCreatedEntry | undefined;
      let target: Awaited<ReturnType<typeof resolveFusePublicationTarget>> | undefined;
      let failed = false;
      try {
        if (input !== undefined && input.attr.type !== 'file' && input.attr.type !== 'directory') throw new FsError('EINVAL');
        if (resolved[1]!.endsWith('/')) {
          await statFusePath(fs, resolved[1]!, signal);
          throw new FsError('EISDIR');
        }
        if (input === undefined || input.attr.type === 'directory') {
          const target = await resolveFusePublicationTarget(fs, resolved[1]!, { ...signal, followFinal: mode !== 1 });
          try { throw new FsError(mode === 1 && target.entry ? 'EEXIST' : 'EISDIR'); }
          finally { await finishCleanup(target.forget, true); }
        }
        const modeOptions = input.attr.permissions === false || input.attr.mode === undefined ? {} : { mode: input.attr.mode & 0o7777 };
        if (cp !== undefined) {
          if (!fs.create) unsupported('cp');
          target = await resolveFusePublicationTarget(fs, resolved[1]!, { ...signal, followFinal: false });
          if (target.entry?.attr.type === 'symlink') unsupported('cp destination symlink');
          if (target.entry?.attr.type === 'directory') throw new FsError('EISDIR');
          if (target.entry !== undefined) {
            const same = await compareFuseInodes(fs, input.ino, fs, target.entry.ino, signal);
            if (same !== false) throw new FsError(same ? 'EINVAL' : 'ENOTSUP');
            if (!cp.force) {
              if (cp.errorOnExist) throw new FsError('EEXIST');
              return;
            }
            if (!fs.unlink) unsupported('cp');
            const parent = await fs.getattr(target.parent, undefined, signal);
            // Retain the parent for ordinary native removal. A file revision
            // alone does not imply that its directory supports guarded removal.
            await fs.unlink(target.parent, target.name, { ...signal,
              ...(parent.conditionalRemoval !== true || target.entry.attr.revision === undefined
                ? {} : { expected: target.entry.attr.revision }) });
          }
          output = await fs.create(target.parent, target.name, { ...signal, ...modeOptions, flag: 'wx', access: 'write', writeOperation: 'write' });
        } else {
          output = await openFuseFile(fs, resolved[1]!, { ...signal, ...modeOptions, flag: mode === 1 ? 'wx' : 'a', writeOperation: 'write' });
          if (output.creation !== 'created') {
            const same = await compareFuseInodes(fs, input.ino, fs, output.ino, signal);
            if (same !== false) throw new FsError(same ? 'EINVAL' : 'ENOTSUP');
          }
        }
        await fs.setattr(output.ino, { size: 0n }, output.fh, signal);
        let offset = 0n;
        for (;;) {
          const chunk = await fs.read(input.ino, input.fh, offset, 65536, signal);
          if (!(chunk instanceof Uint8Array) || chunk.length > 65536) throw new FsError('EIO');
          if (!chunk.length) break;
          let written = 0;
          while (written < chunk.length) {
            const count = await fs.write(output.ino, output.fh, offset + BigInt(written), chunk.subarray(written), signal);
            if (!Number.isSafeInteger(count) || count <= 0 || count > chunk.length - written) throw new FsError('EIO');
            written += count;
          }
          offset += BigInt(chunk.length);
        }
        if ((cp !== undefined || output.creation !== 'created') && output.attr.permissions !== false
          && input.attr.permissions !== false && input.attr.mode !== undefined) {
          await fs.setattr(output.ino, { mode: input.attr.mode & 0o7777 }, output.fh, signal);
        }
        if (fs.flush) await fs.flush(output.ino, output.fh, signal);
      } catch (error) { failed = true; throw error; }
      finally {
        await finishCleanup(async () => {
          const releaseOptions = failed ? { discard: true } : undefined;
          const results = await Promise.allSettled([input?.release(), target?.forget(),
            ...(output === undefined ? [] : 'release' in output ? [output.release(releaseOptions)]
              : [fs.release(output.ino, output.fh, releaseOptions), fs.forget(output.ino, 1)]),
          ]);
          const failure = results.find(result => result.status === 'rejected');
          if (failure?.status === 'rejected') throw failure.reason;
        }, failed);
      }
    }).catch(error => {
      if (error instanceof FsError && !(this.#signal?.aborted && error === this.#signal.reason))
        throw toFsError(error, { syscall: cp === undefined ? "copyFile" : "cp", path: typeof source === "string" ? source : this.#path(source), dest: typeof destination === "string" ? destination : this.#path(destination) });
      throw error;
    });
  }

  async cp(source: unknown, destination: unknown, value?: unknown): Promise<void> {
    const options = optionsRecord(value, ["recursive", "force", "errorOnExist", "mode", "dereference", "preserveTimestamps", "verbatimSymlinks"]);
    if (booleanValue(options.dereference) || booleanValue(options.preserveTimestamps) || booleanValue(options.verbatimSymlinks)) unsupported("cp options");
    const recursive = booleanValue(options.recursive);
    const force = booleanValue(options.force, true);
    const errorOnExist = booleanValue(options.errorOnExist);
    if (options.mode !== undefined && options.mode !== 0 && options.mode !== 1) unsupported("cp mode");
    const from = this.#path(source);
    const to = this.#path(destination);
    const canonicalFrom = await this.realpath(from);
    let ancestor = to === this.#root ? to : this.#primitives.paths.dirname(to);
    let canonicalAncestor: string;
    while (true) {
      try {
        canonicalAncestor = await this.realpath(ancestor);
        break;
      } catch (error) {
        if (!hasCode(error, "ENOENT")) throw error;
        const parent = this.#primitives.paths.dirname(ancestor);
        if (parent === ancestor) throw error;
        ancestor = parent;
      }
    }
    const canonicalTo = this.#primitives.paths.resolve(canonicalAncestor, this.#primitives.paths.relative(ancestor, to));
    if (canonicalFrom === "/" || canonicalTo === canonicalFrom || canonicalTo.startsWith(`${canonicalFrom}/`)) throw fsError("EINVAL", "cp", to);
    const copy = async (current: string, target: string): Promise<void> => {
      const sourceStat = await this.lstat(current);
      if (sourceStat.isSymbolicLink()) unsupported("cp symlink");
      let destinationStat: FsBridgeStats | undefined;
      try {
        destinationStat = await this.lstat(target);
      } catch (error) {
        if (!hasCode(error, "ENOENT")) throw error;
      }
      if (destinationStat?.isSymbolicLink()) unsupported("cp destination symlink");
      if (sourceStat.isDirectory()) {
        if (!recursive) throw fsError("EISDIR", "cp", current);
        if (destinationStat !== undefined && !destinationStat.isDirectory()) throw fsError("ENOTDIR", "cp", target);
        if (destinationStat === undefined) {
          await this.mkdir(this.#primitives.paths.dirname(target), { recursive: true });
          await this.mkdir(target, { mode: (sourceStat.mode & 0o7777) | 0o700 });
        }
        for (const entry of await this.readdir(current)) await copy(childPath(current, entry), childPath(target, entry));
        if (destinationStat === undefined) await this.chmod(target, sourceStat.mode & 0o7777);
      } else {
        if (destinationStat?.isDirectory()) throw fsError("EISDIR", "cp", target);
        await this.mkdir(this.#primitives.paths.dirname(target), { recursive: true });
        await this.#copyFile(current, target, options.mode === 1 ? 1 : 0, { force, errorOnExist });
      }
    };
    await copy(from, to);
  }

  readlink(path: unknown, options?: ObjectEncodingOptions | FsBridgeEncoding | null): Promise<string>;
  readlink(path: unknown, options: BufferEncodingOption): Promise<Binary>;
  readlink(path: unknown, options?: ObjectEncodingOptions | BufferEncodingOption | string | null): Promise<string | Binary>;
  async readlink(path: unknown, value?: unknown): Promise<string | Binary> {
    const codec = this.#encoding(optionsRecord(value, ["encoding"]).encoding, "utf8", true);
    const target = await this.#call([path], async (signal, resolved, fs) => {
      const entry = await resolveFusePath(fs, resolved[0]!, { ...signal, followFinal: false });
      let failed = false;
      try { return await this.#fs.readlink(entry.ino, signal); }
      catch (error) { failed = true; throw error; }
      finally { await entry.forget().catch(error => { if (!failed) throw error; }); }
    }, undefined, [0]);
    return codec === "buffer" ? this.#primitives.copyBytes(target) : this.#codec.decode(target, codec);
  }

  realpath(path: unknown, options?: ObjectEncodingOptions | FsBridgeEncoding | null): Promise<string>;
  realpath(path: unknown, options: BufferEncodingOption): Promise<Binary>;
  realpath(path: unknown, options?: ObjectEncodingOptions | BufferEncodingOption | string | null): Promise<string | Binary>;
  async realpath(path: unknown, value?: unknown): Promise<string | Binary> {
    const codec = this.#encoding(optionsRecord(value, ["encoding"]).encoding, "utf8", true);
    const local = await this.#call([path], (signal, resolved, fs) => realpathFusePath(fs, resolved[0]!, signal));
    const target = this.#root === '/' ? local : this.#root + (local === '/' ? '' : local);
    assertBridgePath(this.#root, target);
    return codec === "buffer" ? this.#textBytes(target) : this.#codec.decode(this.#textBytes(target), codec);
  }

  mkdtemp(prefix: string, options?: ObjectEncodingOptions | FsBridgeEncoding | null): Promise<string>;
  mkdtemp(prefix: string, options: BufferEncodingOption): Promise<Binary>;
  mkdtemp(prefix: string, options?: ObjectEncodingOptions | BufferEncodingOption | string | null): Promise<string | Binary>;
  async mkdtemp(prefix: string, value?: unknown): Promise<string | Binary> {
    if (typeof prefix !== "string" || prefix.includes("\0")) throw new TypeError("Invalid mkdtemp prefix");
    const codec = this.#encoding(optionsRecord(value, ["encoding"]).encoding, "utf8", true);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const path = prefix + this.#primitives.randomSuffix();
      try {
        await this.mkdir(path, { mode: 0o700 });
        return codec === "buffer" ? this.#textBytes(path) : this.#codec.decode(this.#textBytes(path), codec);
      } catch (error) {
        if (!hasCode(error, "EEXIST")) throw error;
      }
    }
    throw fsError("EEXIST", "mkdtemp", prefix);
  }

  async symlink(target: unknown, path: unknown, type?: unknown): Promise<void> {
    if (type !== undefined && type !== null && type !== "file" && type !== "dir") unsupported("symlink type");
    const linkTarget = this.#primitives.pathValue === undefined ? target : this.#primitives.pathValue(target);
    if (typeof linkTarget !== "string" || linkTarget.includes("\0")) throw new TypeError("Invalid symlink target");
    const destination = this.#path(path);
    const absoluteTarget = this.#path(this.#primitives.paths.isAbsolute(linkTarget)
      ? linkTarget : childPath(this.#primitives.paths.dirname(destination), linkTarget));
    if (this.#root !== "/" && this.#primitives.paths.isAbsolute(linkTarget)) {
      throw fsError("ENOTSUP", "symlink", destination);
    }
    await this.#call([destination, absoluteTarget], (signal, resolved, fs) => symlinkFusePath(fs, linkTarget, resolved[0]!, signal), undefined, [0]);
  }

  async link(existing: unknown, path: unknown): Promise<void> {
    await this.#call([existing, path], (signal, resolved, fs) => linkFusePath(fs, resolved[0]!, resolved[1]!, signal), undefined, [1]);
  }

  async chmod(path: unknown, value: unknown): Promise<void> {
    const mode = modeValue(value, 0);
    await this.#call([path], (signal, resolved, fs) => setattrFusePath(fs, resolved[0]!, { mode }, signal));
  }

  async utimes(path: unknown, atime: unknown, mtime: unknown): Promise<void> {
    const accessTime = timeValue(atime);
    const modificationTime = timeValue(mtime);
    await this.#call([path], (signal, resolved, fs) => setattrFusePath(fs, resolved[0]!, {
      atimeNs: BigInt(Math.trunc(accessTime * 1e6)), mtimeNs: BigInt(Math.trunc(modificationTime * 1e6)),
    }, signal));
  }

  async truncate(path: unknown, length = 0): Promise<void> {
    if (!Number.isInteger(length)) throw new TypeError("Invalid truncate length");
    await this.#call([path], (signal, resolved, fs) => setattrFusePath(fs, resolved[0]!, { size: BigInt(Math.max(0, length)) }, signal));
  }
}
