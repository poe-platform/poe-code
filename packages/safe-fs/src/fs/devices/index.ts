import { createDeviceFuseFileSystem } from "./fuse.js";
import type { FuseFileSystem } from "../../contracts/fuse.js";
import type { ExtractionOptions } from "../../contracts/filesystem.js";
import { snapshotStagingCreation } from "../staging-cleanup.js";
import { FsError, isFsError } from "../../contracts/errors.js";
import { finishCleanup } from "../../contracts/cleanup.js";
import type { FileDescriptor, OpenFileOptions } from "../../contracts/descriptor.js";
import type {
  AppendFileOptions, CapabilityQueryOptions, CopyFileOptions, DirectoryEntry, FileReadHandle, FileResizeHandle, FileResizeOperation, FileResizeOptions, FileStat, FileSystem, OpenReadFileOptions, OpenResizeFileOptions,
  FileSystemCapabilities, FsOptions, RenameOptions, MkdirOptions, ReadDirectoryOptions, ReadFileOptions,
  ReadStreamOptions, RemoveOptions, WriteFileOptions,
  ConditionalFilePublicationOptions, ConditionalWriteFileOptions, ConditionalRemoveFileOptions, ConditionalRemoveEntryOptions, ConditionalRemoveEntryReceiptOptions, CreateStagedFileOptions, FileStaging, FileStagingEntry, FileStagingResolution, PrepareStagingResolutionOptions, PublishStagedFileOptions, PublishStagedFileSetOptions, PrepareDirectoryOptions, StagedFileContent,
} from "../../contracts/filesystem.js";
import type { ByteSource } from "../../contracts/io.js";
import { admitDirectoryEntries, directoryEntryLimit } from "../directory-admission.js";
import { compareEntries, type EntryLocation } from "../mount/comparison.js";
import { deviceDirectory, deviceNames, isDevicePath, lexicalDevicePath, nullPath, resolveDevicePath } from "./path.js";
import { tryResolveMemoryDevicePath } from "../../runtime-core.js";
import { readDeviceBytes, createDeviceYield, deviceReadStream, drainDeviceFile, drainDeviceInput } from "./stream.js";
import { openRetainedReadFile, openRetainedResizeFile, retainedResizeCapabilities, ownedMutationCapabilities, requireOwnedMutation } from "../capabilities.js";
import { pathNamespace } from "../path-namespace.js";
import { runStagingGuard, snapshotDirectoryAncestry, snapshotStagingResolution } from "../staging-ancestry.js";
import { openFileDescriptor } from "../descriptor.js";
import { normalizePath } from "../../contracts/virtual-path.js";

const views = new WeakMap<FileSystem, DeviceFileSystem>();
const deviceCapabilities: FileSystemCapabilities = Object.freeze({
  synchronousStagingResolution: false, synchronousFollowedStagingResolution: false,
  readOnly: false, read: true, stat: true, realpath: true, access: true, readdir: false,
  write: true, append: true, exclusiveCreate: true, streamingRead: true, retainedRead: true,
  streamingWrite: true, streamingAppend: true, independentWriteStreams: true, copy: true, exclusiveCopy: true,
  remove: false, removeDirectory: false, recursiveRemove: false, rename: false,
  mkdir: false, recursiveMkdir: false, symlinks: false, hardlinks: false, readlink: false,
  permissions: false, timestamps: false, truncate: false, randomAccessWrite: false,
  open: true, retainedStagingCleanup: false, atomicFilePublication: false, atomicFileMutation: false, atomicEntryRemoval: false, atomicEntryRemovalReceipt: false, atomicTreeRemoval: false, atomicStagedFileMutation: false, atomicStagedFileBackup: false, atomicFileStaging: false, atomicDirectoryMetadata: false, trustedOwnedStaging: false,
  atomicRename: false, atomicRenameNoReplace: false, descriptorWriteStream: true, retainedResize: true, atomicResize: false,
});

function globalCapabilities(filesystem: FileSystem): FileSystemCapabilities {
  const capabilities: Record<string, boolean | undefined> = { readOnly: false };
  const optional: Record<string, readonly (keyof FileSystem)[]> = {
    open: ["open"],
    retainedStagingCleanup: ["createStagedFile", "publishStagedFile", "removeStagedFile"],
    synchronousDirectoryValidation: ["prepareDirectoryAncestry"], guardedStagingPublication: ["createStagedFile", "publishStagedFile", "removeStagedFile"],
    synchronousStagingResolution: ["prepareStagingResolution"],
    trustedOwnedStaging: ["createStagedFile", "publishStagedFile", "removeStagedFile", "writeFileConditional", "removeFileConditional", "prepareDirectory"],
    atomicStagedFileBackup: ["publishStagedFileSet"], atomicStagedFileMutation: ["createStagedFile", "publishStagedFile", "removeStagedFile"],
    atomicFilePublication: ["publishFileConditional"], atomicEntryRemoval: ["removeEntryConditional"], atomicEntryRemovalReceipt: ["removeEntryConditional"], atomicTreeRemoval: ["removeTreeConditional"], atomicFileMutation: ["writeFileConditional", "removeFileConditional"], atomicFileStaging: ["createStagedFile", "publishStagedFile", "removeStagedFile"], atomicDirectoryMetadata: ["prepareDirectory"],
    streamingRead: ["readStream"], streamingWrite: ["writeStream"], retainedRead: ["openReadFile"],
    streamingAppend: ["writeStream"], descriptorWriteStream: ["writeStream"], retainedResize: ["openResizeFile"], atomicResize: ["resizeFile"],
    symlinks: ["symlink", "readlink"], hardlinks: ["link"], permissions: ["chmod"],
    timestamps: ["utimes"], readlink: ["readlink"], truncate: ["truncate"], removeDirectory: ["rmdir"],
  };
  for (const key of new Set([...Object.keys(filesystem.capabilities), ...Object.keys(deviceCapabilities)])) {
    if (key === "readOnly") continue;
    Object.defineProperty(capabilities, key, { enumerable: true, get() {
      if (key === "copy" || key === "exclusiveCopy") return undefined;
      let declared = filesystem.capabilities[key];
      if (key === "atomicEntryRemovalReceipt") declared = ownedMutationCapabilities(filesystem).atomicEntryRemovalReceipt;
      if (declared === true) {
        const req = optional[key];
        if (req) {
          for (let i = 0; i < req.length; i++) {
            if (typeof filesystem[req[i]!] !== "function") { declared = false; break; }
          }
        }
      }
      if (key === "retainedResize" && filesystem.capabilities.readOnly === true) declared = false;
      if (key === "descriptorWriteStream" && filesystem.capabilities.streamingWrite === false) declared = false;
      return declared === deviceCapabilities[key] ? declared : undefined;
    } });
  }
  return Object.freeze(capabilities);
}

function reserved(path: string): boolean { return path === "/" || path === deviceDirectory || isDevicePath(path); }
function nonnegative(value: number | undefined, path: string): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) throw new FsError("EINVAL", { path });
}

const sharedUnknownEntryAuthority = async () => "unknown" as const;

export class DeviceFileSystem implements FileSystem {
  readonly #filesystem: FileSystem;
  readonly capabilities: FileSystemCapabilities;
  #identityScopeObj: object | undefined;
  #deviceStats = new Map<string, FileStat>();
  #directoryStatObj: FileStat | undefined;
  #fuse: FuseFileSystem | undefined;

  get fuse(): FuseFileSystem | undefined {
    const backing = this.#filesystem.fuse;
    return backing === undefined ? undefined : this.#fuse ??= createDeviceFuseFileSystem(backing);
  }

  get [pathNamespace]() {
    return Reflect.get(this.#filesystem, pathNamespace);
  }

  #deviceStat(path: string): FileStat {
    const cached = this.#deviceStats.get(path);
    if (cached) return cached;
    const identityScope = (this.#identityScopeObj ??= Object.freeze({}));
    const stat: FileStat = Object.freeze({
      type: "character", mode: 0o020666, size: 0, allocatedBytes: 0, uid: 0, gid: 0,
      mtimeMs: 0, atimeMs: 0, ctimeMs: 0, birthtimeMs: 0, identityScope, ino: path === nullPath ? 1 : deviceNames.findIndex(name => path === `/dev/${name}`) + 2, dev: 0, nlink: 1, preferredIoBlockSize: 4096,
    });
    this.#deviceStats.set(path, stat);
    return stat;
  }

  get #directoryStat(): FileStat {
    if (this.#directoryStatObj) return this.#directoryStatObj;
    const identityScope = (this.#identityScopeObj ??= Object.freeze({}));
    return (this.#directoryStatObj = Object.freeze({
      type: "directory", mode: 0o040755, size: 0, allocatedBytes: 0, uid: 0, gid: 0,
      mtimeMs: 0, atimeMs: 0, ctimeMs: 0, birthtimeMs: 0, identityScope, ino: 2, dev: 0, nlink: 1,
    }));
  }

  _resolveEntryView = async (path: string, options: FsOptions): Promise<EntryLocation> => {
    const resolved = await this.#resolve(path, options);
    if (isDevicePath(resolved) || resolved === deviceDirectory) {
      return { filesystem: this, path: resolved, stat: isDevicePath(resolved) ? this.#deviceStat(resolved) : this.#directoryStat, readOnly: false };
    }
    return { filesystem: this.#filesystem, path };
  };

  _entryAuthority = sharedUnknownEntryAuthority;

  get trackDirectory(): FileSystem["trackDirectory"] {
    return this.#filesystem.trackDirectory?.bind(this.#filesystem);
  }

  constructor(filesystem: FileSystem) {
    this.#filesystem = filesystem;
    this.capabilities = globalCapabilities(filesystem);
    let methods: Map<PropertyKey, { backing: unknown; bound: unknown }> | undefined;
    const view = new Proxy(this, {
      set: (_target, property, value) => Reflect.set(filesystem, property, value, filesystem),
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (typeof value !== "function" || property === "constructor") return value;
        const backing = Reflect.get(filesystem, property, filesystem);
        const cached = methods?.get(property);
        if (cached && cached.backing === backing) return cached.bound;
        const bound = value.bind(target);
        (methods ??= new Map()).set(property, { backing, bound });
        return bound;
      },
    });
    return view;
  }

  #resolve(path: string, options: FsOptions, followFinal = true, resizeCreate?: boolean, traversal?: { virtual: boolean }) {
    return resolveDevicePath(this.#filesystem, path, options, followFinal, resizeCreate, traversal);
  }

  #tryResolveSync(path: string, options: FsOptions): string | undefined {
    if (options.signal?.aborted) return undefined;
    if (Reflect.get(this.#filesystem, pathNamespace) === undefined) {
      return tryResolveMemoryDevicePath(this.#filesystem, path);
    }
    return undefined;
  }

  async #mutable(path: string, options: FsOptions, followFinal = true): Promise<void> {
    if (reserved(await this.#resolve(path, options, followFinal))) throw new FsError("EBUSY", { path });
  }

  async #writeTarget(path: string, options: WriteFileOptions): Promise<boolean> {
    let resolved: string;
    try { resolved = await this.#resolve(path, options); }
    catch (error) {
      options.signal?.throwIfAborted();
      if ((options.flag === "wx" || options.flag === "ax") && isFsError(error, "ELOOP")) return false;
      throw error;
    }
    if (isDevicePath(resolved)) {
      if (options.flag === "wx" || options.flag === "ax") throw new FsError("EEXIST", { path });
      if (options.flag !== undefined && options.flag !== "w" && options.flag !== "a") throw new FsError("EINVAL", { path });
      return true;
    }
    if (resolved === "/" || resolved === deviceDirectory) throw new FsError("EISDIR", { path });
    return false;
  }

  canonicalizeMissingTarget(path: string, options: FsOptions = {}): string | undefined {
    options.signal?.throwIfAborted();
    const resolved = lexicalDevicePath(path);
    return reserved(resolved) ? resolved : this.#filesystem.canonicalizeMissingTarget?.(path, options);
  }

  async capabilitiesFor(path: string, options: CapabilityQueryOptions = {}): Promise<FileSystemCapabilities> {
    options.signal?.throwIfAborted();
    if (options.stagingResolution === true && (normalizePath(path) !== path || !path.startsWith("/"))) throw new FsError("EINVAL", { path });
    let resolved: string;
    let selected: FileSystemCapabilities | undefined;
    const traversal = options.stagingResolution === true ? { virtual: false } : undefined;
    try { resolved = await this.#resolve(path, options, options.stagingResolution === true ? options.followFinalSymlink === true : options.create !== undefined || options.creation !== "exclusive", options.create, traversal); }
    catch (error) {
      options.signal?.throwIfAborted();
      if (options.create !== true || !isFsError(error, "ENOENT")) throw error;
      // Implicit prefixes need not exist before the authoritative backend opens
      // a new file. Resolve device aliases without creating namespace entries.
      resolved = await this.#resolve(path, options);
      options.signal?.throwIfAborted();
      if (reserved(resolved)) throw error;
      const query = this.#filesystem.capabilitiesFor;
      options.signal?.throwIfAborted();
      selected = (query === undefined || query === null ? undefined : await Reflect.apply(query, this.#filesystem, [path, options])) ?? this.#filesystem.capabilities;
      options.signal?.throwIfAborted();
      if (selected.implicitDirectories !== true) throw error;
    }
    options.signal?.throwIfAborted();
    if (options.create !== undefined && (resolved === deviceDirectory || resolved === "/")) throw new FsError("EISDIR", { syscall: "capabilitiesFor", path });
    if (isDevicePath(resolved)) return deviceCapabilities;
    if (resolved === deviceDirectory) return { ...deviceCapabilities, open: false, readdir: true, write: false, append: false,
      exclusiveCreate: false, streamingWrite: false, streamingAppend: false, independentWriteStreams: false, descriptorWriteStream: false,
      retainedRead: false, retainedResize: false, streamingRead: false, copy: false, exclusiveCopy: false };
    // This intent cannot bind virtual traversal. Do not infer other path
    // capabilities by resolving the shadowed entry in the backing filesystem.
    if (traversal?.virtual) return Object.freeze({ synchronousStagingResolution: false, synchronousFollowedStagingResolution:false });
    if (selected === undefined) {
      const query = this.#filesystem.capabilitiesFor;
      options.signal?.throwIfAborted();
      selected = query === undefined || query === null ? undefined : await Reflect.apply(query, this.#filesystem, [path, options]);
    }
    options.signal?.throwIfAborted();
    const observed = ownedMutationCapabilities(this.#filesystem, selected ?? this.#filesystem.capabilities);
    options.signal?.throwIfAborted();
    const capabilities = observed.retainedResize === true ? retainedResizeCapabilities(this.#filesystem, observed) : observed;
    let unavailable: Record<string, false> | undefined;
    if (options.stagingResolution === true && observed.synchronousStagingResolution === true) {
      try {
        const resolution = snapshotStagingResolution(await this.#filesystem.prepareStagingResolution!(path, options));
        options.signal?.throwIfAborted();
        if (resolution.path !== resolved) throw new FsError("EAGAIN", { path });
        if ([resolution.path, ...resolution.traversed.map(entry => entry.path)].some(entry => entry === deviceDirectory || entry.startsWith(`${deviceDirectory}/`))) {
          (unavailable ??= {}).synchronousStagingResolution = false;
          unavailable.synchronousFollowedStagingResolution = false;
        }
        runStagingGuard(resolution.validate);
      } catch (error) {
        options.signal?.throwIfAborted();
        if (!isFsError(error, "ENOTSUP")) throw error;
        (unavailable ??= {}).synchronousStagingResolution = false;
        unavailable.synchronousFollowedStagingResolution = false;
      }
    }
    if (resolved.startsWith(`${deviceDirectory}/`)) {
      const u = unavailable ??= {};
      u.atomicStagingAncestry = false;
      u.synchronousDirectoryValidation = false;
      u.synchronousStagingResolution = false;
      u.synchronousFollowedStagingResolution = false;
    }
    if (typeof this.#filesystem.open !== "function" && capabilities.open !== false) (unavailable ??= {}).open = false;
    if (typeof this.#filesystem.readStream !== "function" && capabilities.streamingRead !== false) (unavailable ??= {}).streamingRead = false;
    if (typeof this.#filesystem.writeStream !== "function") {
      if (capabilities.streamingWrite !== false) (unavailable ??= {}).streamingWrite = false;
      if (capabilities.streamingAppend !== false) (unavailable ??= {}).streamingAppend = false;
      if (capabilities.descriptorWriteStream !== false) (unavailable ??= {}).descriptorWriteStream = false;
    }
    if (typeof this.#filesystem.openReadFile !== "function" && capabilities.retainedRead !== false) (unavailable ??= {}).retainedRead = false;
    if (observed.atomicResize === true && (typeof this.#filesystem.resizeFile !== "function" || observed.readOnly === true) && capabilities.atomicResize !== false) (unavailable ??= {}).atomicResize = false;
    const result = unavailable ? { ...capabilities, ...unavailable } : capabilities;
    options.signal?.throwIfAborted();
    return result;
  }

  stat(path: string, options: FsOptions = {}): Promise<FileStat> {
    if (this.#tryResolveSync(path, options) !== undefined) {
      return this.#filesystem.stat(path, options);
    }
    return this.#statSlow(path, options);
  }

  async #statSlow(path: string, options: FsOptions): Promise<FileStat> {
    const resolved = await this.#resolve(path, options);
    options.signal?.throwIfAborted();
    if (isDevicePath(resolved)) return { ...this.#deviceStat(resolved) };
    if (resolved === deviceDirectory) return { ...this.#directoryStat };
    const stat = this.#filesystem.stat;
    options.signal?.throwIfAborted();
    const result = await Reflect.apply(stat, this.#filesystem, [path, options]);
    options.signal?.throwIfAborted();
    return result;
  }

  lstat(path: string, options: FsOptions = {}): Promise<FileStat> {
    if (this.#tryResolveSync(path, options) !== undefined) {
      return this.#filesystem.lstat(path, options);
    }
    return this.#lstatSlow(path, options);
  }

  async #lstatSlow(path: string, options: FsOptions): Promise<FileStat> {
    const resolved = await this.#resolve(path, options, false);
    options.signal?.throwIfAborted();
    if (isDevicePath(resolved)) return { ...this.#deviceStat(resolved) };
    if (resolved === deviceDirectory) return { ...this.#directoryStat };
    const lstat = this.#filesystem.lstat;
    options.signal?.throwIfAborted();
    const result = await Reflect.apply(lstat, this.#filesystem, [path, options]);
    options.signal?.throwIfAborted();
    return result;
  }

  compareEntry(path: string, peer: FileSystem, peerPath: string, options: FsOptions = {}) {
    return compareEntries(this, path, peer, peerPath, options);
  }

  realpath(path: string, options: FsOptions = {}): Promise<string> {
    if (this.#tryResolveSync(path, options) !== undefined) {
      return this.#filesystem.realpath(path, options);
    }
    return this.#realpathSlow(path, options);
  }

  async #realpathSlow(path: string, options: FsOptions): Promise<string> {
    const resolved = await this.#resolve(path, options);
    return reserved(resolved) ? resolved : this.#filesystem.realpath(path, options);
  }

  readFile(path: string, options: ReadFileOptions = {}): Promise<Uint8Array> {
    if (this.#tryResolveSync(path, options) !== undefined) {
      return this.#filesystem.readFile(path, options);
    }
    return this.#readFileSlow(path, options);
  }

  async #readFileSlow(path: string, options: ReadFileOptions): Promise<Uint8Array> {
    const resolved = await this.#resolve(path, options);
    if (isDevicePath(resolved)) {
      if (options.maxBytes !== Infinity) nonnegative(options.maxBytes, path);
      if (resolved !== nullPath) throw new FsError("EFBIG", { path, message: "device input has no end; use bounded stream or descriptor reads" });
      return new Uint8Array();
    }
    if (resolved === deviceDirectory) throw new FsError("EISDIR", { path });
    return this.#filesystem.readFile(path, options);
  }

  readStream(path: string, options: ReadStreamOptions = {}): ByteSource {
    return deviceReadStream(async () => {
      const resolved = await this.#resolve(path, options);
      if (isDevicePath(resolved)) {
        nonnegative(options.start, path); nonnegative(options.endExclusive, path); nonnegative(options.chunkSize, path);
        if (options.chunkSize === 0 || (options.endExclusive !== undefined && options.endExclusive < (options.start ?? 0))) throw new FsError("EINVAL", { path });
        return { async *[Symbol.asyncIterator]() {
          if (resolved === nullPath) return;
          let remaining = options.endExclusive === undefined ? Infinity : options.endExclusive - (options.start ?? 0);
          const chunkSize = Math.min(options.chunkSize ?? 65536, 65536);
          const yieldAfterRead = createDeviceYield();
          while (remaining > 0) {
            options.signal?.throwIfAborted();
            const chunk = readDeviceBytes(resolved, Math.min(chunkSize, remaining));
            remaining -= chunk.byteLength;
            yield chunk;
            await yieldAfterRead(chunk.byteLength, options.signal);
          }
        } };
      }
      if (resolved === deviceDirectory) throw new FsError("EISDIR", { path });
      if (!this.#filesystem.readStream) throw new FsError("ENOTSUP", { path });
      return this.#filesystem.readStream(path, options);
    }, options.signal);
  }

  async openReadFile(path: string, options: OpenReadFileOptions = {}): Promise<FileReadHandle> {
    const resolved = await this.#resolve(path, options);
    if (!isDevicePath(resolved)) {
      if (resolved === deviceDirectory) throw new FsError("EISDIR", { path });
      return openRetainedReadFile(this.#filesystem, path, options);
    }
    const stat = this.#deviceStat(resolved);
    const yieldAfterRead = createDeviceYield();
    let closed = false;
    const check = (settings: FsOptions) => { settings.signal?.throwIfAborted(); if (closed) throw new FsError("EBADF", { path }); };
    return {
      async stat(settings = {}) { check(settings); return { ...stat }; },
      async read(position, maxBytes, settings = {}) {
        check(settings); nonnegative(position, path); nonnegative(maxBytes, path);
        if (resolved === nullPath) return new Uint8Array();
        const length = Math.min(maxBytes, 65536);
        await yieldAfterRead(length, settings.signal);
        check(settings);
        return readDeviceBytes(resolved, length);
      },
      async seekEnd(settings = {}) { check(settings); return 0n; },
      async close() { closed = true; },
    };
  }

  async open(path: string, options: OpenFileOptions): Promise<FileDescriptor> {
    options?.signal?.throwIfAborted();
    if (!options || typeof options !== "object") throw new FsError("EINVAL", { syscall: "open", path });
    const resolved = await this.#resolve(path, options, !options.noFollow && options.creation !== "exclusive");
    options.signal?.throwIfAborted();
    if (isDevicePath(resolved)) return openFileDescriptor<FileStat>(path, options, {
      noFollow: true, position: true, positionedRead: true, positionedWrite: true, positionedAppendWrite: true,
      readObservation: resolved === nullPath,
      openTruncate: true, delegateZeroLengthWrite: true, truncate: false, synchronization: "none",
    }, async admitted => {
      if (admitted.creation === "exclusive") throw new FsError("EEXIST", { syscall: "open", path });
      const yieldAfterWrite = createDeviceYield();
      return {
        resource: this.#deviceStat(resolved),
        probeRead: async () => "ready",
        getPosition: async () => 0,
        stat: async stat => ({ ...stat }),
        read: async (_stat, buffer, _position, forwarded) => {
          if (resolved === nullPath) return 0;
          for (let offset = 0; offset < buffer.byteLength; offset += 65536) {
            const chunk = buffer.subarray(offset, offset + 65536);
            await yieldAfterWrite(chunk.byteLength, forwarded.signal);
            chunk.set(readDeviceBytes(resolved, chunk.byteLength));
          }
          return buffer.byteLength;
        },
        write: async (_stat, buffer, _position, forwarded) => {
          await yieldAfterWrite(buffer.byteLength, forwarded.signal);
          return buffer.byteLength;
        },
        truncate: async () => { throw new FsError("ENOTSUP", { syscall: "ftruncate", path }); },
        sync: async () => { throw new FsError("ENOTSUP", { syscall: "fsync", path }); },
        close: async () => {},
      };
    });
    if (resolved === deviceDirectory) throw new FsError("ENOTSUP", { syscall: "open", path });
    const query = this.#filesystem.capabilitiesFor;
    options.signal?.throwIfAborted();
    const capabilities = query && !options.noFollow && options.creation !== "exclusive" ? await Reflect.apply(query, this.#filesystem, [path, options]) : this.#filesystem.capabilities;
    options.signal?.throwIfAborted();
    const open = this.#filesystem.open;
    options.signal?.throwIfAborted();
    if (capabilities.readOnly === true && (options.access === "write" || options.access === "readwrite" || options.creation === "ifMissing" || options.creation === "exclusive" || options.truncate === true || options.append === true)) throw new FsError("EROFS", { syscall: "open", path });
    if (capabilities.open === false || typeof open !== "function") throw new FsError("ENOTSUP", { syscall: "open", path });
    let descriptor: FileDescriptor | undefined;
    try {
      descriptor = await Reflect.apply(open, this.#filesystem, [path, options]);
      options.signal?.throwIfAborted();
      return descriptor;
    } catch (error) {
      if (descriptor) await finishCleanup(() => descriptor!.close(), true);
      options.signal?.throwIfAborted();
      throw error;
    }
  }

  async resizeFile(path: string, operation: FileResizeOperation, options: FileResizeOptions = {}): Promise<void> {
    await this.#mutable(path, options);
    const capabilities = await this.capabilitiesFor(path, options);
    options.signal?.throwIfAborted();
    if (capabilities.readOnly === true) throw new FsError("EROFS", { syscall: "resizeFile", path });
    const resize = this.#filesystem.resizeFile;
    options.signal?.throwIfAborted();
    if (capabilities.atomicResize !== true || typeof resize !== "function") throw new FsError("ENOTSUP", { syscall: "resizeFile", path });
    await Reflect.apply(resize, this.#filesystem, [path, operation, options]);
    options.signal?.throwIfAborted();
  }

  async openResizeFile(path: string, options: OpenResizeFileOptions = {}): Promise<FileResizeHandle> {
    options.signal?.throwIfAborted();
    const resolution = this.#resolve(path, options, true, options.create ?? false);
    const signal = options.signal;
    const resolved = await (signal ? new Promise<string>((resolve, reject) => {
      const abort = (): void => { signal.removeEventListener("abort", abort); reject(signal.reason); };
      signal.addEventListener("abort", abort, { once: true });
      resolution.then(
        value => { signal.removeEventListener("abort", abort); resolve(value); },
        error => { signal.removeEventListener("abort", abort); reject(error); },
      );
      if (signal.aborted) abort();
    }) : resolution);
    options.signal?.throwIfAborted();
    if (resolved === deviceDirectory || resolved === "/") throw new FsError("EISDIR", { syscall: "openResizeFile", path });
    if (!isDevicePath(resolved)) return openRetainedResizeFile(this.#filesystem, path, options);
    const stat = this.#deviceStat(resolved);
    let closing: Promise<void> | undefined;
    const check = (settings: FsOptions, syscall: string): void => {
      settings.signal?.throwIfAborted();
      if (closing) throw new FsError("EBADF", { syscall, path });
    };
    return {
      async stat(settings = {}) { check(settings, "fstat"); return { ...stat }; },
      async seekEnd(settings = {}) { check(settings, "lseek"); return 0n; },
      async truncate(_length, settings = {}) {
        check(settings, "ftruncate");
        throw new FsError("EINVAL", { syscall: "ftruncate", path });
      },
      close: () => closing ??= Promise.resolve(),
    };
  }

  async writeFile(path: string, data: Uint8Array, options: WriteFileOptions = {}): Promise<void> {
    if (await this.#writeTarget(path, options)) {
      if (!(data instanceof Uint8Array)) throw new TypeError("File data must be Uint8Array");
      return;
    }
    await this.#filesystem.writeFile(path, data, options);
  }

  async appendFile(path: string, data: Uint8Array, options: AppendFileOptions = {}): Promise<void> {
    if (await this.#writeTarget(path, options)) {
      if (!(data instanceof Uint8Array)) throw new TypeError("File data must be Uint8Array");
      return;
    }
    await this.#filesystem.appendFile(path, data, options);
  }

  async writeStream(path: string, source: ByteSource, options: WriteFileOptions = {}): Promise<void> {
    if (await this.#writeTarget(path, options)) return drainDeviceInput(source, options.signal);
    if (!this.#filesystem.writeStream) throw new FsError("ENOTSUP", { path });
    await this.#filesystem.writeStream(path, source, options);
  }

  async *iterateDirectory(path: string, options: FsOptions = {}): AsyncIterable<DirectoryEntry> {
    const resolved = await this.#resolve(path, options);
    if (isDevicePath(resolved)) throw new FsError("ENOTDIR", { syscall: "iterateDirectory", path });
    const virtual: readonly string[] = resolved === "/" ? ["dev"] : resolved === deviceDirectory ? deviceNames : [];
    if (!this.#filesystem.iterateDirectory) throw new FsError("ENOTSUP", { syscall: "iterateDirectory", path });
    const seen = new Set<string>();
    try {
      for await (const entry of this.#filesystem.iterateDirectory(virtual.length ? resolved : path, options)) {
        options.signal?.throwIfAborted();
        if (entry.name === "." || entry.name === "..") continue;
        if (!entry.name || entry.name.includes("/") || entry.name.includes("\0")) throw new FsError("EIO", { path, message: "invalid directory entry" });
        if (virtual.includes(entry.name)) {
          if (seen.has(entry.name)) continue;
          seen.add(entry.name);
          yield { name: entry.name, type: resolved === "/" ? "directory" : "character" };
        } else yield { name: entry.name, type: entry.type };
      }
    } catch (error) {
      options.signal?.throwIfAborted();
      if (!virtual.length || !isFsError(error, "ENOENT") && !isFsError(error, "ENOTDIR")) throw error;
    }
    options.signal?.throwIfAborted();
    for (const name of virtual) if (!seen.has(name)) yield { name, type: resolved === "/" ? "directory" : "character" };
  }

  readdir(path: string, options: ReadDirectoryOptions = {}): Promise<DirectoryEntry[]> {
    const fast = this.#tryResolveSync(path, options);
    if (fast !== undefined && fast !== "/") {
      return this.#filesystem.readdir(path, options);
    }
    return this.#readdirSlow(path, options);
  }

  async #readdirSlow(path: string, options: ReadDirectoryOptions): Promise<DirectoryEntry[]> {
    const resolved = await this.#resolve(path, options);
    if (isDevicePath(resolved)) throw new FsError("ENOTDIR", { path });
    if (resolved !== "/" && resolved !== deviceDirectory) return this.#filesystem.readdir(path, options);
    const limit = directoryEntryLimit(options, path);
    let entries: DirectoryEntry[];
    try { entries = await this.#filesystem.readdir(resolved, options); }
    catch (error) {
      options.signal?.throwIfAborted();
      if (!isFsError(error, "ENOENT") && !isFsError(error, "ENOTDIR")) throw error;
      entries = [];
    }
    options.signal?.throwIfAborted();
    const merged = new Map<string, DirectoryEntry>();
    for (const entry of entries) {
      if (entry.name === "." || entry.name === "..") continue;
      if (!entry.name || entry.name.includes("/") || entry.name.includes("\0")) throw new FsError("EIO", { path, message: "invalid directory entry" });
      merged.set(entry.name, { name: entry.name, type: entry.type });
      admitDirectoryEntries(merged.size, limit, path);
    }
    for (const name of resolved === "/" ? ["dev"] : deviceNames) {
      merged.set(name, { name, type: resolved === "/" ? "directory" : "character" });
      admitDirectoryEntries(merged.size, limit, path);
    }
    return [...merged.values()];
  }

  mkdir(path: string, options: MkdirOptions = {}): Promise<void> {
    if (this.#tryResolveSync(path, options) !== undefined) {
      return this.#filesystem.mkdir(path, options);
    }
    return this.#mkdirSlow(path, options);
  }

  async #mkdirSlow(path: string, options: MkdirOptions): Promise<void> {
    const resolved = await this.#resolve(path, options);
    if (reserved(resolved)) {
      if (!isDevicePath(resolved) && options.recursive) return;
      throw new FsError("EEXIST", { path });
    }
    await this.#filesystem.mkdir(path, options);
  }

  async trashPut(path: string, options: FsOptions = {}): Promise<void> {
    await this.#mutable(path, options, false);
    if (!this.#filesystem.trashPut) throw new FsError("ENOTSUP", {path});
    await this.#filesystem.trashPut(path, options);
  }
  async trashList(path: string, options: FsOptions = {}) {
    if (!this.#filesystem.trashList) throw new FsError("ENOTSUP", {path});
    return this.#filesystem.trashList(path, options);
  }
  async trashRestore(path: string, item: string, options: FsOptions = {}): Promise<void> {
    if (!this.#filesystem.trashRestore) throw new FsError("ENOTSUP", {path});
    await this.#filesystem.trashRestore(path, item, options);
  }

  rm(path: string, options: RemoveOptions = {}): Promise<void> {
    if (this.#tryResolveSync(path, options) !== undefined) {
      return this.#filesystem.rm(path, options);
    }
    return this.#rmSlow(path, options);
  }

  async #rmSlow(path: string, options: RemoveOptions): Promise<void> {
    await this.#mutable(path, options, false);
    await this.#filesystem.rm(path, options);
  }

  async unlink(path: string, options: FsOptions = {}): Promise<void> {
    await this.#mutable(path, options, false);
    if (!this.#filesystem.unlink) throw new FsError("ENOTSUP", { syscall: "unlink", path });
    options.signal?.throwIfAborted();
    await this.#filesystem.unlink(path, options);
  }

  async rmdir(path: string, options: FsOptions = {}): Promise<void> {
    const resolved = await this.#resolve(path, options, false);
    if (isDevicePath(resolved)) throw new FsError("ENOTDIR", { path });
    if (reserved(resolved)) throw new FsError("EBUSY", { path });
    if (!this.#filesystem.rmdir) throw new FsError("ENOTSUP", { path });
    await this.#filesystem.rmdir(path, options);
  }

  async publishFileConditional(path: string, source: ByteSource, options: ConditionalFilePublicationOptions): Promise<FileStat> {
    await this.#mutable(path, options, false);
    await requireOwnedMutation(this.#filesystem, path, "atomicFilePublication", options, options.expected === null);
    if (!this.#filesystem.publishFileConditional) throw new FsError("ENOTSUP", { path });
    return this.#filesystem.publishFileConditional(path, source, options);
  }

  async writeFileConditional(path: string, data: Uint8Array, options: ConditionalWriteFileOptions): Promise<FileStat> {
    await this.#mutable(path, options, false);
    await requireOwnedMutation(this.#filesystem, path, "atomicFileMutation", options, options.expected === null);
    if (!this.#filesystem.writeFileConditional) throw new FsError("ENOTSUP", { path });
    return this.#filesystem.writeFileConditional(path, data, options);
  }

  removeEntryConditional(path: string, options: ConditionalRemoveEntryOptions & { readonly returnRemainingStat?: false | undefined }): Promise<void>;
  removeEntryConditional(path: string, options: ConditionalRemoveEntryReceiptOptions): Promise<void | FileStat>;
  async removeEntryConditional(path: string, options: ConditionalRemoveEntryReceiptOptions): Promise<void | FileStat> {
    options = { ...options };
    const requested = options.returnRemainingStat === true;
    await this.#mutable(path, options, false);
    await requireOwnedMutation(this.#filesystem, path, "atomicEntryRemoval", options);
    if (requested) await requireOwnedMutation(this.#filesystem, path, "atomicEntryRemovalReceipt", options);
    if (!this.#filesystem.removeEntryConditional) throw new FsError("ENOTSUP", { path });
    const receipt = await this.#filesystem.removeEntryConditional(path, options);
    return requested && receipt !== undefined ? Object.freeze({ ...receipt }) : undefined;
  }

  async removeFileConditional(path: string, options: ConditionalRemoveFileOptions): Promise<void> {
    await this.#mutable(path, options, false);
    await requireOwnedMutation(this.#filesystem, path, "atomicFileMutation", options);
    if (!this.#filesystem.removeFileConditional) throw new FsError("ENOTSUP", { path });
    await this.#filesystem.removeFileConditional(path, options);
  }

  async removeTreeConditional(path: string, options: ConditionalRemoveEntryOptions): Promise<void> {
    await this.#mutable(path, options, false);
    await requireOwnedMutation(this.#filesystem, path, "atomicTreeRemoval", options);
    if (!this.#filesystem.removeTreeConditional) throw new FsError("ENOTSUP", { path });
    await this.#filesystem.removeTreeConditional(path, options);
  }

  async createStagedFile(path: string, name: string, content: StagedFileContent, options: CreateStagedFileOptions): Promise<FileStaging> {
    options = snapshotStagingCreation(options, path);
    await this.#mutable(path, options, false);
    await requireOwnedMutation(this.#filesystem, path, "atomicFileStaging", options, true);
    if (options.retainCleanup === true) await requireOwnedMutation(this.#filesystem, path, "retainedStagingCleanup", options, true);
    if (!this.#filesystem.createStagedFile) throw new FsError("ENOTSUP", { path });
    return this.#filesystem.createStagedFile(path, name, content, options);
  }

  async publishStagedFile(staging: FileStaging, destination: string, options: PublishStagedFileOptions): Promise<void> {
    options.signal?.throwIfAborted();
    if (options.ancestors !== undefined) {
      const entries = snapshotDirectoryAncestry(options.ancestors);
      if (entries.some(entry => entry.path === deviceDirectory || entry.path.startsWith(`${deviceDirectory}/`))) throw new FsError("ENOTSUP", { path: destination });
      await requireOwnedMutation(this.#filesystem, destination, "atomicStagingAncestry", options, options.destination === null);
    }
    for (const path of [staging.directory.path, staging.file.path, destination]) await this.#mutable(path, options, false);
    await requireOwnedMutation(this.#filesystem, staging.directory.path, "atomicFileStaging", options);
    await requireOwnedMutation(this.#filesystem, destination, "atomicFileStaging", options, options.destination === null);
    if (options.preserveIdentity) await requireOwnedMutation(this.#filesystem, destination, "atomicStagedFileMutation", options);
    if (!this.#filesystem.publishStagedFile) throw new FsError("ENOTSUP", { path: destination });
    if (options.commitGuard !== undefined) await requireOwnedMutation(this.#filesystem, destination, "guardedStagingPublication", options, options.destination === null);
    await this.#filesystem.publishStagedFile(staging, destination, options);
  }

  async publishStagedFileSet(receipt: FileStaging, destination: string, supplied: PublishStagedFileSetOptions): Promise<FileStat> {
    const publish = this.#filesystem.publishStagedFileSet;
    if (!publish) throw new FsError("ENOTSUP", { path: destination });
    const entry = (value: FileStagingEntry): FileStagingEntry => ({ path: value.path, stat: { ...value.stat } });
    const staging = { ...receipt, parent: entry(receipt.parent), directory: entry(receipt.directory), file: entry(receipt.file) };
    const options: PublishStagedFileSetOptions = {
      ...supplied,
      parent: { ...supplied.parent },
      destination: supplied.destination === null ? null : { ...supplied.destination },
      companions: supplied.companions.map(value => ({ ...value, expected: value.expected === null ? null : { ...value.expected } })),
      ...(supplied.ancestors === undefined ? {} : { ancestors: snapshotDirectoryAncestry(supplied.ancestors) }),
    };
    options.signal?.throwIfAborted();
    const capabilities = await this.#filesystem.capabilitiesFor?.(destination, { ...options, create: options.destination === null }) ?? this.#filesystem.capabilities;
    if (capabilities.readOnly === true) throw new FsError("EROFS", { path: destination });
    // The parent is an identity guard, not an entry being replaced. Root is a
    // valid parent; the synthetic device directory still cannot own staging.
    const parentPath = await this.#resolve(staging.parent.path, options, false);
    if (parentPath === deviceDirectory || isDevicePath(parentPath)) throw new FsError("EBUSY", { path: staging.parent.path });
    await this.#mutable(staging.directory.path, options, false);
    const guards: (() => true)[] = [];
    if (options.ancestors) guards.push(await this.prepareDirectoryAncestry(options.ancestors, options));
    for (const companion of options.companions) {
      if (companion.keepDestination) await requireOwnedMutation(this.#filesystem, companion.path, "atomicStagedFileBackup", options, companion.expected === null);
    }
    for (const path of [staging.file.path, destination, ...options.companions.map(value => value.path)]) {
      await this.#mutable(path, options, false);
      const resolution = await this.prepareStagingResolution(path, options);
      guards.push(resolution.validate);
    }
    const callerGuard = options.commitGuard;
    options.signal?.throwIfAborted();
    return publish.call(this.#filesystem, staging, destination, { ...options, commitGuard: () => {
      options.signal?.throwIfAborted();
      if (callerGuard !== undefined) runStagingGuard(callerGuard);
      // Recheck every route in the backend's atomic commit, so a source cannot
      // cross into the virtual device namespace after asynchronous admission.
      for (const guard of guards) runStagingGuard(guard);
      options.signal?.throwIfAborted();
      return true;
    } });
  }

  async prepareDirectoryAncestry(ancestors: readonly FileStagingEntry[], options: FsOptions = {}): Promise<() => true> {
    options.signal?.throwIfAborted();
    try {
      const entries = snapshotDirectoryAncestry(ancestors);
      const controls: FsOptions = options.signal === undefined ? {} : { signal: options.signal };
      controls.signal?.throwIfAborted();
      if (entries.some(entry => entry.path === deviceDirectory || entry.path.startsWith(`${deviceDirectory}/`))
        || !this.#filesystem.prepareDirectoryAncestry) {
        throw new FsError("ENOTSUP", { syscall: "prepareDirectoryAncestry" });
      }
      for (const entry of entries) {
        const declared = await this.#filesystem.capabilitiesFor?.(entry.path, { ...controls, stagingAncestry: true }) ?? this.#filesystem.capabilities;
        controls.signal?.throwIfAborted();
        if (declared.synchronousDirectoryValidation !== true) throw new FsError("ENOTSUP", { syscall: "prepareDirectoryAncestry", path: entry.path });
      }
      const guard = await this.#filesystem.prepareDirectoryAncestry(entries, controls);
      controls.signal?.throwIfAborted();
      if (typeof guard !== "function") throw new FsError("ENOTSUP", { syscall: "prepareDirectoryAncestry" });
      return () => {
        controls.signal?.throwIfAborted();
        runStagingGuard(guard);
        return true;
      };
    } catch (error) { options.signal?.throwIfAborted(); throw error; }
  }

  async prepareStagingResolution(path: string, options: PrepareStagingResolutionOptions = {}): Promise<FileStagingResolution> {
    const controls: PrepareStagingResolutionOptions = {...(options.signal === undefined ? {} : { signal: options.signal }), ...(options.followFinalSymlink === true ? {followFinalSymlink:true} : {})};
    controls.signal?.throwIfAborted();
    if (normalizePath(path) !== path || !path.startsWith("/")) throw new FsError("EINVAL", { path });
    try {
      const traversal = { virtual: false };
      const resolved = await this.#resolve(path, controls, controls.followFinalSymlink === true, undefined, traversal);
      controls.signal?.throwIfAborted();
      if (traversal.virtual) throw new FsError("ENOTSUP", { path });
      const declared = ownedMutationCapabilities(this.#filesystem,
        await this.#filesystem.capabilitiesFor?.(path, { ...controls, stagingResolution: true }) ?? this.#filesystem.capabilities);
      controls.signal?.throwIfAborted();
      if (declared.synchronousStagingResolution !== true || controls.followFinalSymlink === true && declared.synchronousFollowedStagingResolution !== true || !this.#filesystem.prepareStagingResolution) throw new FsError("ENOTSUP", { path });
      const receipt = snapshotStagingResolution(await this.#filesystem.prepareStagingResolution(path, controls));
      controls.signal?.throwIfAborted();
      if (receipt.path !== resolved) throw new FsError("EAGAIN", { path });
      if ([receipt.path, ...receipt.traversed.map(entry => entry.path)].some(entry => entry === deviceDirectory || entry.startsWith(`${deviceDirectory}/`))) {
        throw new FsError("ENOTSUP", { path });
      }
      const validate = (): true => { controls.signal?.throwIfAborted(); runStagingGuard(receipt.validate); return true; };
      runStagingGuard(validate);
      return snapshotStagingResolution({ ...receipt, validate });
    } catch (error) { controls.signal?.throwIfAborted(); throw error; }
  }

  async removeStagedFile(staging: FileStaging, options: FsOptions = {}): Promise<void> {
    for (const path of [staging.directory.path, staging.file.path]) await this.#mutable(path, options, false);
    await requireOwnedMutation(this.#filesystem, staging.directory.path, "atomicFileStaging", options);
    if (!this.#filesystem.removeStagedFile) throw new FsError("ENOTSUP", { path: staging.directory.path });
    await this.#filesystem.removeStagedFile(staging, options);
  }

  async prepareDirectory(path: string, options: PrepareDirectoryOptions): Promise<FileStat> {
    await this.#mutable(path, options, false);
    await requireOwnedMutation(this.#filesystem, path, "atomicDirectoryMetadata", options, options.expected === null);
    if (!this.#filesystem.prepareDirectory) throw new FsError("ENOTSUP", { path });
    return this.#filesystem.prepareDirectory(path, options);
  }

  async rename(source: string, destination: string, options: RenameOptions = {}): Promise<void> {
    await this.#mutable(source, options, false); await this.#mutable(destination, options, false);
    if (options.noReplace) {
      const capabilities = await this.#filesystem.capabilitiesFor?.(destination, options) ?? this.#filesystem.capabilities;
      options.signal?.throwIfAborted();
      if (capabilities.atomicRenameNoReplace !== true) throw new FsError("ENOTSUP", { syscall: "rename", path: source, dest: destination });
    }
    await this.#filesystem.rename(source, destination, options);
  }

  async copyFile(source: string, destination: string, options: CopyFileOptions = {}): Promise<void> {
    const target = await this.#resolve(destination, options);
    if (isDevicePath(target) && options.exclusive) throw new FsError("EEXIST", { path: destination });
    const origin = await this.#resolve(source, options);
    if (!isDevicePath(target) && !isDevicePath(origin)) {
      if (target === "/" || target === deviceDirectory) throw new FsError("EISDIR", { path: destination });
      await this.#filesystem.copyFile(source, destination, options);
      return;
    }
    if (isDevicePath(target)) {
      if (origin === nullPath) return;
      if (isDevicePath(origin)) return drainDeviceInput(this.readStream(source, options), options.signal);
      if (origin === "/" || origin === deviceDirectory) throw new FsError("EISDIR", { path: source });
      const capabilities = await this.capabilitiesFor(source, options);
      if (this.#filesystem.readStream && capabilities.streamingRead !== false) {
        await drainDeviceInput(this.#filesystem.readStream(source, options), options.signal);
      } else if (this.#filesystem.openReadFile && capabilities.retainedRead !== false) {
        await drainDeviceFile(await this.#filesystem.openReadFile(source, options), options.signal);
      } else throw new FsError("ENOTSUP", { path: source });
      return;
    }
    if (reserved(target)) throw new FsError("EISDIR", { path: destination });
    if (origin !== nullPath) {
      if (!this.#filesystem.writeStream) throw new FsError("ENOTSUP", { path: destination });
      await this.#filesystem.writeStream(destination, this.readStream(source, options), { ...options, flag: options.exclusive ? "wx" : "w" });
    } else await this.#filesystem.writeFile(destination, new Uint8Array(), { ...options, flag: options.exclusive ? "wx" : "w" });
  }

  access(path: string, mode = 0, options: FsOptions = {}): Promise<void> {
    if (this.#tryResolveSync(path, options) !== undefined) {
      return this.#filesystem.access(path, mode, options);
    }
    return this.#accessSlow(path, mode, options);
  }

  async #accessSlow(path: string, mode: number, options: FsOptions): Promise<void> {
    const resolved = await this.#resolve(path, options);
    if (isDevicePath(resolved) || resolved === deviceDirectory) {
      if (!Number.isInteger(mode) || mode < 0 || mode > 7) throw new FsError("EINVAL", { path });
      if ((isDevicePath(resolved) && (mode & 1)) || (resolved === deviceDirectory && (mode & 2))) throw new FsError("EACCES", { path });
      return;
    }
    await this.#filesystem.access(path, mode, options);
  }

  async readlink(path: string, options: FsOptions = {}): Promise<string> {
    if (reserved(await this.#resolve(path, options, false))) throw new FsError("EINVAL", { path });
    if (!this.#filesystem.readlink) throw new FsError("ENOTSUP", { path });
    return this.#filesystem.readlink(path, options);
  }

  async symlink(target: string, path: string, options: FsOptions = {}): Promise<void> {
    await this.#mutable(path, options, false);
    if (!this.#filesystem.symlink) throw new FsError("ENOTSUP", { path });
    await this.#filesystem.symlink(target, path, options);
  }

  async confineTrustedExtraction(roots: readonly string[], options: ExtractionOptions = {}): Promise<FileSystem> {
    options.signal?.throwIfAborted();
    const operation = this.#filesystem.confineTrustedExtraction ?? this.#filesystem.confineExtraction;
    if (!operation) throw new FsError("ENOTSUP", { syscall: "confineTrustedExtraction" });
    return operation.call(this.#filesystem, roots, options);
  }

  async confineExtraction(roots: readonly string[], options: ExtractionOptions = {}): Promise<FileSystem> {
    options.signal?.throwIfAborted();
    if (!this.#filesystem.confineExtraction) throw new FsError("ENOTSUP", { syscall: "confineExtraction" });
    // Extraction uses only the backing namespace; synthetic devices must never
    // become archive publication destinations.
    return this.#filesystem.confineExtraction(roots, options);
  }

  async link(existingPath: string, newPath: string, options: FsOptions = {}): Promise<void> {
    await this.#mutable(existingPath, options, false); await this.#mutable(newPath, options, false);
    if (!this.#filesystem.link) throw new FsError("ENOTSUP", { path: newPath });
    await this.#filesystem.link(existingPath, newPath, options);
  }

  async chmod(path: string, mode: number, options: FsOptions = {}): Promise<void> {
    await this.#mutable(path, options);
    if (!this.#filesystem.chmod) throw new FsError("ENOTSUP", { path });
    await this.#filesystem.chmod(path, mode, options);
  }

  async utimes(path: string, atimeMs: number, mtimeMs: number, options: FsOptions = {}): Promise<void> {
    await this.#mutable(path, options);
    if (!this.#filesystem.utimes) throw new FsError("ENOTSUP", { path });
    await this.#filesystem.utimes(path, atimeMs, mtimeMs, options);
  }

  async truncate(path: string, length?: number, options: FsOptions = {}): Promise<void> {
    await this.#mutable(path, options);
    if (!this.#filesystem.truncate) throw new FsError("ENOTSUP", { path });
    await this.#filesystem.truncate(path, length, options);
  }
}

export function createDeviceFileSystem(filesystem: FileSystem): DeviceFileSystem {
  if (filesystem instanceof DeviceFileSystem) return filesystem;
  let view = views.get(filesystem);
  if (!view) { view = new DeviceFileSystem(filesystem); views.set(filesystem, view); }
  return view;
}
