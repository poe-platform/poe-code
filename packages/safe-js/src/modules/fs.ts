import {
  accessFusePath,
  readFuseFile,
  writeFuseFile,
  statFusePath,
  readFuseDirectory,
  readlinkFusePath,
  realpathFusePath,
  resolveFusePath,
  resolveFusePublicationTarget,
  mkdirFusePath,
  rmdirFusePath,
  removeFusePath,
  renameFusePath,
  linkFusePath,
  symlinkFusePath,
  setattrFusePath,
  type FuseFileSystem,
  type FuseStat
} from "@poe-code/safe-fs/runtime-core";
import {
  fsConstants as nodeFsConstants,
  hostFs as nodeFsPromises,
  hostPlatform,
  inspect
} from "#safe-js-platform";
import type {
  FsBridgeDirent as Dirent,
  FsBridgeStats as Stats,
  FsBridgeEncoding
} from "@poe-code/safe-fs/core";
type PathLike = string | Uint8Array | URL;

import { dirname, isAbsolute, resolve, sep } from "./paths.js";

import { accessDeniedSystemError } from "#safe-js-platform";
import { fsCodec } from "./fs-codec.js";
import { FsError, isPathWithin } from "@poe-code/safe-fs/core";

import type { Budget } from "../interp/budget.js";
import { getOwnErrorCode, type SystemError } from "../error-codes.js";
import { declareHostOperation, declareBudgetedHostOperation } from "../interp/host-bridge.js";
import {
  type CanonicalPathFs,
  containsPath,
  resolveCanonicalPath,
  type Stat
} from "./canonical-path.js";
import type { PendingHostCallPolicyMode } from "../snapshot/policy.js";

type FsOperationName =
  | "access"
  | "appendFile"
  | "chmod"
  | "copyFile"
  | "cp"
  | "link"
  | "lstat"
  | "mkdir"
  | "mkdtemp"
  | "readFile"
  | "readdir"
  | "readlink"
  | "realpath"
  | "rename"
  | "rm"
  | "rmdir"
  | "stat"
  | "symlink"
  | "truncate"
  | "utimes"
  | "writeFile";

// Operations whose node result already crosses into the sandbox unchanged.
type FsPassthroughName = Exclude<
  FsOperationName,
  "lstat" | "mkdtemp" | "readFile" | "readdir" | "readlink" | "realpath" | "stat"
>;

// Whether node answers with a Buffer when an encoding is not given: readFile
// defaults to a Buffer, while readdir, readlink, realpath, and mkdtemp default to
// utf8 yet still answer with one for a buffer encoding.
const BUFFER_BY_DEFAULT = {
  readFile: true,
  readdir: false,
  readlink: false,
  realpath: false,
  mkdtemp: false
} as const;

// Why each option node declares cannot be honoured here, written once for every
// operation that declares it.
const REFUSED_OPTION_REASONS = {
  signal:
    "the sandbox has no AbortController, and cancelling a run is the host's to request rather than the script's",
  // Node 22 ignores this option, while Node 24 stat and memfs honour it.
  // Refuse it consistently rather than expose host-dependent missing-path results.
  throwIfNoEntry:
    "support differs across host runtimes and filesystem implementations, so catch the ENOENT rejection instead",
  // cp's filter is a callback the host would invoke, which a sandbox closure can cross the
  // bridge to serve. It is refused for what happens around the call rather than during it:
  // the digest that identifies a host call across a snapshot is built by stringifying the
  // arguments, and a function does not survive that, so cp(filter: keep) and
  // cp(filter: drop) are one call to the resume machinery.
  filter:
    "a closure is dropped from the digest that identifies a host call across a snapshot, so a resumed run could reconcile against a copy that took a different set of files, and under a root it would read the rewritten host paths rather than the ones the script wrote — walk the tree with readdir and copy the entries you want instead"
} as const;

const UNKNOWN_OPTION_REASON =
  "node declares no such option for it, and an unrecognised option is refused rather than silently ignored";

// Refused by the root rather than by the module, so it is kept apart from the refusals
// above: with no root there is no boundary to cross and node's own option is honoured.
//
// cp is the one operation that reads a whole tree in a single call, which makes it the one
// whose src and dest are not the only paths it touches. Those two are canonicalized and
// proven inside root; a symlink nested inside the tree is never seen. With dereference node
// copies what such a link points at rather than the link, landing content from outside root
// inside it under a name every later check reads as contained — so the option would hand a
// script the reads the root exists to refuse. Without dereference the link is copied as a
// link, which stays unreadable, so only this option is refused.
const ROOT_REFUSED_DEREFERENCE_REASON =
  "a root canonicalizes cp's src and dest but never the paths nested inside the tree, so node would copy an escaping link's target inside root where the script could read it — copy without dereference and a nested link stays a link the root still refuses to read through";

type FsOptionSurface = {
  // Which argument node reads the options bag from.
  readonly argument: number;
  readonly honoured: readonly string[];
  readonly refused: readonly (keyof typeof REFUSED_OPTION_REASONS)[];
};

// Every operation node gives an options bag, the argument it reads the bag from,
// and each option split into the ones forwarded to node untouched and the ones
// refused by name. An option node honours and this table omits is refused as
// unknown, so a silently ignored option is not reachable; the audit in
// fs.option-surface.test.ts proves the split covers node's own typings, which is
// what keeps a handle, stream, or watcher option node adds later from passing
// through unclassified.
//
// The operations absent here are the ones node gives no options bag: access,
// chmod, copyFile, truncate, and utimes read a trailing mode, length, or time
// that node validates itself, and link, rename, and symlink take paths alone.
//
// rmdir carries maxRetries and retryDelay because node validates both (its
// recursive option is deprecated but still honoured), even though @types/node has
// already dropped rmdir's options argument for a future node that removes them.
export const FS_OPTION_SURFACE: Record<
  | "appendFile"
  | "cp"
  | "lstat"
  | "mkdir"
  | "mkdtemp"
  | "readFile"
  | "readdir"
  | "readlink"
  | "realpath"
  | "rm"
  | "rmdir"
  | "stat"
  | "writeFile",
  FsOptionSurface
> = {
  appendFile: {
    argument: 2,
    honoured: ["encoding", "mode", "flag", "flush"],
    // node's appendFile forwards to writeFile, so it honours a signal even though
    // @types/node does not declare one for it.
    refused: ["signal"]
  },
  // node reads cp's bag from a parameter it names opts rather than options, and validates
  // every key it knows — while still ignoring one it does not, which is what the unknown
  // refusal covers. mode is copyFile's flag set rather than a permission.
  cp: {
    argument: 2,
    honoured: [
      "dereference",
      "errorOnExist",
      "force",
      "mode",
      "preserveTimestamps",
      "recursive",
      "verbatimSymlinks"
    ],
    refused: ["filter"]
  },
  lstat: { argument: 1, honoured: ["bigint"], refused: ["throwIfNoEntry"] },
  mkdir: { argument: 1, honoured: ["recursive", "mode"], refused: [] },
  mkdtemp: { argument: 1, honoured: ["encoding"], refused: [] },
  readFile: { argument: 1, honoured: ["encoding", "flag"], refused: ["signal"] },
  readdir: { argument: 1, honoured: ["encoding", "withFileTypes", "recursive"], refused: [] },
  readlink: { argument: 1, honoured: ["encoding"], refused: [] },
  realpath: { argument: 1, honoured: ["encoding"], refused: [] },
  rm: { argument: 1, honoured: ["force", "recursive", "maxRetries", "retryDelay"], refused: [] },
  rmdir: { argument: 1, honoured: ["recursive", "maxRetries", "retryDelay"], refused: [] },
  stat: { argument: 1, honoured: ["bigint"], refused: ["throwIfNoEntry"] },
  writeFile: { argument: 2, honoured: ["encoding", "mode", "flag", "flush"], refused: ["signal"] }
};

const STAT_NUMBER_FIELDS = [
  "dev",
  "mode",
  "nlink",
  "uid",
  "gid",
  "rdev",
  "blksize",
  "ino",
  "size",
  "blocks",
  "atimeMs",
  "mtimeMs",
  "ctimeMs",
  "birthtimeMs"
] as const;

const FILE_TYPE_PREDICATES = [
  "isFile",
  "isDirectory",
  "isSymbolicLink",
  "isBlockDevice",
  "isCharacterDevice",
  "isFIFO",
  "isSocket"
] as const;

// node compares this encoding name case-sensitively; any other casing is an
// invalid encoding node rejects on its own.
const BUFFER_ENCODING = "buffer";

// The syscall node blames when each operation fails, read back from node itself:
// several do not match the fs function name, so they cannot be derived from it.
const FS_SYSCALLS = {
  access: "access",
  appendFile: "open",
  chmod: "chmod",
  copyFile: "copyfile",
  // node's cp is its own JavaScript layer rather than a syscall wrapper, so it blames the
  // fs function by name: its ERR_FS_CP_* errors carry syscall 'cp'.
  cp: "cp",
  link: "link",
  lstat: "lstat",
  mkdir: "mkdir",
  mkdtemp: "mkdtemp",
  readFile: "open",
  readdir: "scandir",
  readlink: "readlink",
  realpath: "realpath",
  rename: "rename",
  rm: "lstat",
  rmdir: "rmdir",
  stat: "stat",
  symlink: "symlink",
  truncate: "open",
  utimes: "utime",
  writeFile: "open"
} as const satisfies Record<FsOperationName, string>;

// The name node blames when an operation's path argument is invalid, read back
// from node itself: several do not match the fs function name — readlink blames
// oldPath and mkdtemp blames prefix. Listed in node's own argument order, so the
// length also says how many leading arguments are paths, and every one of them is
// resolved against root and proven inside it.
//
// The two-path operations are the ones node reports with a dest field beside path,
// cp excepted: it raises its own ERR_FS_CP_* errors, which carry a path alone. A
// root denial for cp still names both paths, which is SafeJS's own shape rather
// than an imitation of node's — the denial reports the call that was refused, and
// node's cp has no error to copy here because it never refuses one for a root.
const FS_PATH_ARGUMENTS = {
  access: ["path"],
  appendFile: ["path"],
  chmod: ["path"],
  copyFile: ["src", "dest"],
  // node blames these by the same names it uses for copyFile's two paths.
  cp: ["src", "dest"],
  link: ["existingPath", "newPath"],
  lstat: ["path"],
  mkdir: ["path"],
  mkdtemp: ["prefix"],
  readFile: ["path"],
  readdir: ["path"],
  readlink: ["oldPath"],
  realpath: ["path"],
  rename: ["oldPath", "newPath"],
  rm: ["path"],
  rmdir: ["path"],
  stat: ["path"],
  symlink: ["target", "path"],
  truncate: ["path"],
  utimes: ["path"],
  writeFile: ["path"]
} as const satisfies Record<FsOperationName, readonly string[]>;

const ACCESS_DENIED_CODE = "EACCES";

const INVALID_ARGUMENT_CODE = "ERR_INVALID_ARG_VALUE";

const INVALID_ARGUMENT_TYPE_CODE = "ERR_INVALID_ARG_TYPE";

const NULL_BYTE = "\u0000";

// libuv numbers errno differently per platform, so the errno and message paired
// with EACCES come from node's own table rather than a hardcoded -13.
const [ACCESS_DENIED_ERRNO, ACCESS_DENIED_MESSAGE] = accessDeniedSystemError;

export type FsImplementation = Pick<typeof nodeFsPromises, FsOperationName>;

type FsHostOperation = (...args: readonly unknown[]) => unknown;

type FileTypePredicates = {
  readonly [Name in (typeof FILE_TYPE_PREDICATES)[number]]: () => boolean;
};

export type SandboxStats = {
  readonly [Name in (typeof STAT_NUMBER_FIELDS)[number]]: number;
} & FileTypePredicates;

export type SandboxDirent = {
  readonly name: string;
  readonly parentPath: string;
} & FileTypePredicates;

type StringEncoding = FsBridgeEncoding;

type EncodingOptions = StringEncoding | { encoding: StringEncoding };

type ReadFileOptions = StringEncoding | { encoding: StringEncoding; flag?: string };

type ReaddirOptions = {
  encoding?: StringEncoding;
  recursive?: boolean;
};

type StatOptions = {
  bigint?: false;
};

export type FsModuleOptions = {
  /** Dangling-symlink canonicalization quota; unlimited by default. */
  maxSymlinkFollows?: number;
  hostReadMemoryLimit?: number;
  readFileMaxBytes?: number;
} & (
  | {
      root?: string;
      fs?: FsImplementation;
      adapter?: never;
      cwd?: never;
      signal?: never;
    }
  | {
      adapter: FuseFileSystem;
      root?: string;
      cwd?: string;
      signal?: AbortSignal;
      fs?: never;
    }
);

export type FsModule = Pick<FsImplementation, FsPassthroughName> & {
  readFile(path: PathLike, options: ReadFileOptions): Promise<string>;
  readlink(path: PathLike, options?: EncodingOptions): Promise<string>;
  realpath(path: PathLike, options?: EncodingOptions): Promise<string>;
  mkdtemp(prefix: string, options?: EncodingOptions): Promise<string>;
  readdir: {
    (path: PathLike, options: ReaddirOptions & { withFileTypes: true }): Promise<SandboxDirent[]>;
    (
      path: PathLike,
      options?: StringEncoding | (ReaddirOptions & { withFileTypes?: false })
    ): Promise<string[]>;
  };
  stat(path: PathLike, options?: StatOptions): Promise<SandboxStats>;
  lstat(path: PathLike, options?: StatOptions): Promise<SandboxStats>;
  constants: {
    F_OK: number;
    R_OK: number;
    W_OK: number;
    X_OK: number;
    COPYFILE_EXCL: number;
  };
};

export type FsModuleExports = FsModule & { default: FsModuleExports; promises: FsModuleExports };

export function makeFsModule(options: FsModuleOptions = {}): FsModuleExports {
  assertSupportedPlatform();
  const maxSymlinkFollows = options.maxSymlinkFollows ?? Infinity;
  const hostReadMemoryLimit = options.hostReadMemoryLimit ?? Infinity;
  const readFileMaxBytes = options.readFileMaxBytes ?? Infinity;
  for (const limit of [hostReadMemoryLimit, readFileMaxBytes, maxSymlinkFollows]) {
    if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 0))
      throw new TypeError("Filesystem read limits must be non-negative safe integers or Infinity.");
  }

  if (options.fs && "capabilities" in options.fs) {
    throw new TypeError("Pass safe-fs FileSystem through the adapter option, not fs.");
  }

  if (options.adapter !== undefined && options.fs !== undefined) {
    throw new TypeError("fs module accepts either adapter or fs, not both.");
  }

  if (
    options.adapter === undefined &&
    (options.cwd !== undefined || options.signal !== undefined)
  ) {
    throw new TypeError("fs module cwd and signal require an adapter.");
  }

  if (
    options.cwd !== undefined &&
    (typeof options.cwd !== "string" || !options.cwd.startsWith("/") || options.cwd.includes("\0"))
  ) {
    throw new TypeError("fs module cwd must be an absolute virtual path without null bytes.");
  }

  if (options.adapter !== undefined) return makeFuseFsModule(options);
  const implementation = options.fs ?? nodeFsPromises;
  const fs =
    options.root === undefined
      ? implementation
      : makeRootedFs(implementation, options.root, maxSymlinkFollows);
  const readFile = bindStringResult(fs, "readFile");
  const module: FsModule = {
    access: bind(fs, "access", "re-issue"),
    appendFile: bind(fs, "appendFile", "read-side-effect"),
    chmod: bind(fs, "chmod", "read-side-effect"),
    copyFile: bind(fs, "copyFile", "read-side-effect"),
    cp: bind(fs, "cp", "read-side-effect"),
    link: bind(fs, "link", "read-side-effect"),
    lstat: bindStat(fs, "lstat"),
    mkdir: bind(fs, "mkdir", "read-side-effect"),
    // Creates a directory, so it cannot be re-issued on resume like the other
    // string-result operations, but its name still crosses as a Buffer for a buffer
    // encoding and so goes through the same guard.
    mkdtemp: bindStringResult(fs, "mkdtemp", "read-side-effect"),
    readFile,
    readdir: bindReaddir(fs),
    readlink: bindStringResult(fs, "readlink"),
    realpath: bindStringResult(fs, "realpath"),
    rename: bind(fs, "rename", "read-side-effect"),
    rm: bind(fs, "rm", "read-side-effect"),
    rmdir: bind(fs, "rmdir", "read-side-effect"),
    stat: bindStat(fs, "stat"),
    symlink: bind(fs, "symlink", "read-side-effect"),
    truncate: bind(fs, "truncate", "read-side-effect"),
    utimes: bind(fs, "utimes", "read-side-effect"),
    writeFile: bind(fs, "writeFile", "read-side-effect"),
    constants: {
      F_OK: nodeFsConstants.F_OK,
      R_OK: nodeFsConstants.R_OK,
      W_OK: nodeFsConstants.W_OK,
      X_OK: nodeFsConstants.X_OK,
      COPYFILE_EXCL: nodeFsConstants.COPYFILE_EXCL
    }
  };
  return Object.assign(module, { default: module, promises: module }) as FsModuleExports;
}

function makeFuseFsModule(
  options: Extract<FsModuleOptions, { adapter: FuseFileSystem }>
): FsModuleExports {
  const core = options.adapter;
  const controls = options.signal === undefined ? {} : { signal: options.signal };
  const rootPath =
    options.root === undefined && options.cwd === undefined
      ? undefined
      : resolve("/", options.root ?? options.cwd!);
  if (options.root !== undefined && !options.root.trim())
    throw new Error("fs module root must be a non-empty string.");
  const cwd = options.cwd ?? rootPath ?? "/";
  const bag = (value: unknown): Record<string, unknown> =>
    value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const encoding = (value: unknown, fallback = "utf8"): FsBridgeEncoding => {
    const selected = typeof value === "string" ? value : (bag(value).encoding ?? fallback);
    if (typeof selected !== "string" || !fsCodec.isEncoding(selected))
      throw new TypeError("Invalid encoding");
    return selected as FsBridgeEncoding;
  };
  const mode = (value: unknown, fallback: number): number => {
    if (
      typeof value === "string" &&
      (!value.length || [...value].some((character) => character < "0" || character > "7"))
    )
      throw new TypeError("Invalid file mode");
    const selected = typeof value === "string" ? Number.parseInt(value, 8) : (value ?? fallback);
    if (
      typeof selected !== "number" ||
      !Number.isSafeInteger(selected) ||
      selected < 0 ||
      selected > 0o7777
    )
      throw new TypeError("Invalid file mode");
    return selected;
  };
  const boolean = (value: unknown, fallback = false): boolean => {
    if (value === undefined) return fallback;
    if (typeof value !== "boolean") throw new TypeError("Expected boolean filesystem option");
    return value;
  };
  const predicates = (type: FuseStat["type"]): FileTypePredicates => ({
    isFile: () => type === "file",
    isDirectory: () => type === "directory",
    isSymbolicLink: () => type === "symlink",
    isBlockDevice: () => false,
    isCharacterDevice: () => type === "character",
    isFIFO: () => type === "fifo",
    isSocket: () => type === "socket"
  });
  const stat = (attr: FuseStat): SandboxStats => ({
    dev: Number(attr.dev ?? 0n),
    ino: Number(attr.ino ?? 0n),
    size: Number(attr.size),
    mode: attr.mode ?? 0,
    nlink: Number(attr.nlink ?? 1n),
    uid: attr.uid ?? 0,
    gid: attr.gid ?? 0,
    rdev: Number((attr.rdevMajor ?? 0n) * 256n + (attr.rdevMinor ?? 0n)),
    blksize: Number(attr.ioBlockSize ?? attr.preferredIoBlockSize ?? 0n),
    blocks: Number(((attr.allocatedBytes ?? attr.size) + 511n) / 512n),
    atimeMs: Number(attr.atimeNs ?? 0n) / 1e6,
    mtimeMs: Number(attr.mtimeNs ?? 0n) / 1e6,
    ctimeMs: Number(attr.ctimeNs ?? 0n) / 1e6,
    birthtimeMs: Number(attr.birthtimeNs ?? 0n) / 1e6,
    ...predicates(attr.type)
  });
  const withRoot = async <Value>(
    name: FsOperationName,
    operation: (fs: FuseFileSystem, path: (value: unknown) => Promise<string>) => Promise<Value>,
    args: readonly unknown[] = []
  ): Promise<Value> => {
    options.signal?.throwIfAborted();
    let follows = 0;
    const limited =
      options.maxSymlinkFollows === undefined || options.maxSymlinkFollows === Infinity
        ? core
        : {
            ...core,
            async readlink(...args: Parameters<FuseFileSystem["readlink"]>) {
              if (++follows > options.maxSymlinkFollows!)
                throw new FsError("ELOOP", { syscall: name });
              return core.readlink(...args);
            }
          };
    let root;
    let createdRoot = false;
    if (rootPath !== undefined) {
      try {
        root = await resolveFusePath(limited, rootPath, controls);
      } catch (error) {
        options.signal?.throwIfAborted();
        if (name !== "mkdir" || !bag(args[1]).recursive || getOwnErrorCode(error) !== "ENOENT")
          throw error;
        try {
          const parent = await resolveFusePath(limited, dirname(rootPath), controls);
          await parent.forget();
        } catch {
          throw createAccessDeniedError(name, rootPath);
        }
        await mkdirFusePath(limited, rootPath, {
          ...controls,
          mode: mode(bag(args[1]).mode, 0o777)
        });
        createdRoot = true;
        root = await resolveFusePath(limited, rootPath, controls);
      }
    }
    let failed = false;
    try {
      if (root && root.attr.type !== "directory") throw new FsError("ENOTDIR", { path: rootPath });
      const rootDomain = root?.boundary ?? core.root;
      const rootParts: string[] = [];
      if (root) {
        let current = root.ino;
        while (current !== rootDomain) {
          let binding;
          for (let index = root.ancestors.length - 1; index >= 0; index--) {
            const candidate = root.ancestors[index]!;
            if (candidate.ino === current) { binding = candidate; break; }
          }
          if (!binding) throw new FsError("ENOTSUP", { syscall: name });
          rootParts.unshift(new TextDecoder("utf-8", { fatal: true }).decode(binding.name));
          current = binding.parent;
        }
      }
      const domainRootPath = "/" + rootParts.join("/");
      const rootSymlinks = new Set<import("@poe-code/safe-fs/runtime-core").FuseInode>();
      const fs: FuseFileSystem = root
        ? {
            ...limited,
            root: root.ino,
            async lookup(...args) {
              const entry = await limited.lookup(...args);
              if (entry.boundary !== undefined && entry.boundary !== rootDomain) return entry;
              if (entry.attr.type === "symlink") rootSymlinks.add(entry.ino);
              return { ...entry, boundary: root.ino };
            },
            ...(limited.create
              ? {
                  async create(...args: Parameters<NonNullable<FuseFileSystem["create"]>>) {
                    const entry = await limited.create!(...args);
                    return entry.boundary !== undefined && entry.boundary !== rootDomain ? entry : { ...entry, boundary: root.ino };
                  }
                }
              : {}),
            async readlink(...args) {
              const target = await limited.readlink(...args);
              if (target[0] !== 47 || !rootSymlinks.has(args[0])) return target;
              const absolute = new TextDecoder("utf-8", { fatal: true }).decode(target);
              if (!isPathWithin(domainRootPath, absolute)) throw createAccessDeniedError(name, absolute);
              return new TextEncoder().encode(
                absolute.slice(domainRootPath === "/" ? 0 : domainRootPath.length) || "/"
              );
            }
          }
        : limited;
      const path = async (value: unknown): Promise<string> => {
        const raw = value as string;
        const absolute = isAbsolute(raw) ? raw : `${cwd}/${raw}`;
        if (rootPath === undefined) return absolute;
        let local: string | undefined;
        if (absolute === rootPath || absolute.startsWith(rootPath === "/" ? "/" : rootPath + "/"))
          local = absolute.slice(rootPath === "/" ? 0 : rootPath.length) || "/";
        else {
          const segments = absolute.split("/").filter(Boolean);
          for (let length = 0; length <= segments.length; length++) {
            let candidate;
            try {
              candidate = await resolveFusePath(
                limited,
                "/" + segments.slice(0, length).join("/"),
                controls
              );
            } catch (error) {
              options.signal?.throwIfAborted();
              if (getOwnErrorCode(error) === "ENOENT" || getOwnErrorCode(error) === "ENOTDIR")
                break;
              throw error;
            }
            try {
              if (candidate.ino === root!.ino) {
                local = "/" + segments.slice(length).join("/");
                break;
              }
            } finally {
              await candidate.forget();
            }
          }
        }
        if (local === undefined)
          throw createAccessDeniedError(
            name,
            readPath(cwd, args[0] ?? raw),
            FS_PATH_ARGUMENTS[name].length > 1 ? readPath(cwd, args[1]) : undefined
          );
        let depth = 0;
        for (const component of local.split("/")) {
          if (component === "..") {
            if (!depth) throw createAccessDeniedError(name, absolute);
            depth--;
          } else if (component && component !== ".") depth++;
        }
        // Qualify the path before no-follow operations too. Actual operations
        // still traverse the retained root, so admission never grants a path.
        try {
          const target = await resolveFusePath(fs, local, controls);
          await target.forget();
        } catch (error) {
          options.signal?.throwIfAborted();
          if (getOwnErrorCode(error) !== "ENOENT") throw error;
        }
        return local;
      };
      const result = await operation(fs, path);
      return (createdRoot ? rootPath : result) as Value;
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      await root?.forget().catch((error) => {
        if (!failed) throw error;
      });
    }
  };
  const operation = (
    name: FsOperationName,
    policy: PendingHostCallPolicyMode,
    run: (
      fs: FuseFileSystem,
      path: (value: unknown) => Promise<string>,
      args: readonly unknown[]
    ) => Promise<unknown>
  ) =>
    declare(name, policy, (...args: readonly unknown[]) => {
      if (name === "mkdir") boolean(bag(args[1]).recursive);
      if (name === "rm" || name === "rmdir") {
        for (const key of ["maxRetries", "retryDelay"]) {
          const value = bag(args[1])[key];
          if (value === undefined) continue;
          if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
            throw new TypeError("Invalid filesystem retry option");
          if (value !== 0) throw new FsError("ENOTSUP", { syscall: name });
        }
      }
      if (name === "stat" || name === "lstat") assertNoBigIntResult(name, args[1]);
      if (name === "readlink" || name === "realpath" || name === "readdir" || name === "mkdtemp")
        assertNoBufferResult(name, args[1]);
      if (rootPath !== undefined) assertRootCanConfineOptions(name, args);
      return withRoot(name, (fs, path) => run(fs, path, args), args);
    });
  let reservedHostReadMemory = 0;
  const read = async (args: readonly unknown[], budget?: Budget): Promise<string> => {
    FS_PATH_ARGUMENTS.readFile.forEach((argument, index) =>
      assertSupportedPath("readFile", argument, args[index])
    );
    assertSupportedOptions("readFile", args);
    assertNoBufferResult("readFile", args[1]);
    if (bag(args[1]).flag !== undefined && bag(args[1]).flag !== "r")
      throw new FsError("ENOTSUP", { syscall: "readFile" });
    const selected = encoding(args[1]);
    const allowance = options.hostReadMemoryLimit ?? Infinity;
    const maximum = Math.max(
      0,
      Math.floor(
        Math.min(
          allowance / 40,
          options.readFileMaxBytes ?? Infinity,
          (budget?.limits.stringLength ?? Infinity) / 2,
          ((budget?.limits.dataSize ?? Infinity) - (budget?.currentDataSize ?? 0)) / 4
        )
      )
    );
    const reservation = Number.isFinite(allowance) ? maximum * 10 : 0;
    if (reservedHostReadMemory + reservation > allowance)
      throw new Error("Filesystem read host memory budget exceeded");
    reservedHostReadMemory += reservation;
    try {
      return await withRoot("readFile", async (fs, path) =>
        fsCodec.decode(
          await readFuseFile(fs, await path(args[0]), {
            ...controls,
            maxBytes: Math.min(maximum, Number.MAX_SAFE_INTEGER)
          }),
          selected
        )
      );
    } finally {
      reservedHostReadMemory -= reservation;
    }
  };
  const readFile = declare("readFile", "re-issue", (...args: readonly unknown[]) => read(args));
  declareBudgetedHostOperation(readFile, read);
  const write = (name: "writeFile" | "appendFile") =>
    operation(name, "read-side-effect", async (fs, path, args) => {
      const settings = bag(args[2]);
      const flag = settings.flag ?? (name === "appendFile" ? "a" : "w");
      if (flag !== "w" && flag !== "wx" && flag !== "a" && flag !== "ax")
        throw new FsError("ENOTSUP", { syscall: name });
      if (settings.flush !== undefined) boolean(settings.flush);
      const data = args[1];
      if (typeof data !== "string" && !(data instanceof Uint8Array))
        throw new TypeError("File data must be a string or Uint8Array");
      const bytes = typeof data === "string" ? fsCodec.encode(data, encoding(args[2])) : data;
      await writeFuseFile(fs, await path(args[0]), bytes, {
        ...controls,
        flag,
        mode: mode(settings.mode, 0o666)
      });
    });
  const copy = async (
    fs: FuseFileSystem,
    source: string,
    destination: string,
    flags = 0
  ): Promise<void> => {
    if (!Number.isSafeInteger(flags) || flags < 0 || flags > 1)
      throw new FsError("ENOTSUP", { syscall: "copyFile" });
    if (!fs.publish) throw new FsError("ENOTSUP", { syscall: "copyFile" });
    const target = await resolveFusePublicationTarget(fs, destination, controls);
    let input: Awaited<ReturnType<typeof resolveFusePath>> | undefined;
    let handle: Awaited<ReturnType<FuseFileSystem["open"]>> | undefined;
    let failed = false;
    try {
      if (target.entry && flags === 1) throw new FsError("EEXIST", { path: destination });
      if (target.entry?.attr.type === "directory")
        throw new FsError("EISDIR", { path: destination });
      if (target.entry && !target.entry.attr.revision) throw new FsError("ENOTSUP");
      if (target.entry?.attr.preserveIdentityPublication === false && target.entry.attr.nlink !== 1n)
        throw new FsError("ENOTSUP", { syscall: "copyFile", path: destination });
      input = await resolveFusePath(fs, source, controls);
      if (input.attr.type !== "file")
        throw new FsError(input.attr.type === "directory" ? "EISDIR" : "EINVAL", { path: source });
      if (target.entry?.ino === input.ino)
        throw new FsError("EINVAL", { path: source, dest: destination });
      handle = await fs.open(input.ino, { ...controls, access: "read" });
      const chunks = (async function* () {
        let offset = 0n;
        for (;;) {
          const chunk = await fs.read(input!.ino, handle!, offset, 65536, controls);
          if (!chunk.length) break;
          offset += BigInt(chunk.length);
          yield chunk;
        }
      })();
      const published = await fs.publish(target.parent, target.name, chunks, {
        ...controls,
        expected: target.entry?.attr.revision ?? null,
        ancestors: target.ancestors,
        preserveIdentity: target.entry !== undefined && target.entry.attr.preserveIdentityPublication !== false,
        mode: (input.attr.mode ?? 0o666) & 0o7777
      });
      await fs.forget(published.ino, 1);
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      const cleanups = [
        ...(handle === undefined ? [] : [() => fs.release(input!.ino, handle!)]),
        ...(input === undefined ? [] : [input.forget]),
        target.forget
      ];
      let cleanupFailure: unknown;
      for (const cleanup of cleanups) {
        try {
          await cleanup();
        } catch (error) {
          cleanupFailure ??= error;
        }
      }
      if (!failed && cleanupFailure !== undefined) await Promise.reject(cleanupFailure);
    }
  };
  const methods = {
    readFile,
    writeFile: write("writeFile"),
    appendFile: write("appendFile"),
    access: operation("access", "re-issue", async (fs, path, args) => {
      await accessFusePath(fs, await path(args[0]), args[1] as number | undefined, controls);
    }),
    chmod: operation("chmod", "read-side-effect", async (fs, path, args) => {
      await setattrFusePath(fs, await path(args[0]), { mode: mode(args[1], 0) }, controls);
    }),
    truncate: operation("truncate", "read-side-effect", async (fs, path, args) => {
      const size = args[1] ?? 0;
      if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0)
        throw new TypeError("Invalid file length");
      await setattrFusePath(fs, await path(args[0]), { size: BigInt(size) }, controls);
    }),
    utimes: operation("utimes", "read-side-effect", async (fs, path, args) => {
      const timestamp = (value: unknown): bigint => {
        if (!(value instanceof Date) && typeof value !== "number" && typeof value !== "string")
          throw new TypeError("Invalid timestamp");
        const seconds = value instanceof Date ? value.getTime() / 1000 : Number(value);
        if (!Number.isFinite(seconds)) throw new TypeError("Invalid timestamp");
        return BigInt(Math.trunc(seconds * 1e9));
      };
      await setattrFusePath(
        fs,
        await path(args[0]),
        { atimeNs: timestamp(args[1]), mtimeNs: timestamp(args[2]) },
        controls
      );
    }),
    stat: operation("stat", "re-issue", async (fs, path, args) => {
      assertNoBigIntResult("stat", args[1]);
      return stat(await statFusePath(fs, await path(args[0]), controls));
    }),
    lstat: operation("lstat", "re-issue", async (fs, path, args) => {
      assertNoBigIntResult("lstat", args[1]);
      return stat(await statFusePath(fs, await path(args[0]), { ...controls, followFinal: false }));
    }),
    mkdir: operation("mkdir", "read-side-effect", async (fs, path, args) => {
      const settings = bag(args[1]);
      const created = await mkdirFusePath(fs, await path(args[0]), {
        ...controls,
        mode: mode(
          typeof args[1] === "number" || typeof args[1] === "string" ? args[1] : settings.mode,
          0o777
        ),
        recursive: boolean(settings.recursive)
      });
      return created === undefined
        ? undefined
        : (rootPath && rootPath !== "/" ? rootPath : "") +
            new TextDecoder("utf-8", { fatal: true }).decode(created.bytes());
    }),
    mkdtemp: operation("mkdtemp", "read-side-effect", async (fs, path, args) => {
      assertNoBufferResult("mkdtemp", args[1]);
      encoding(args[1]);
      const prefix = args[0] as string;
      if (rootPath !== undefined && (isAbsolute(prefix) ? prefix : `${cwd}/${prefix}`) === rootPath)
        throw createAccessDeniedError("mkdtemp", rootPath);
      const absolute = await path(prefix);
      const suffix = crypto.randomUUID().slice(0, 6),
        destination =
          absolute + (prefix.endsWith("/") && !absolute.endsWith("/") ? "/" : "") + suffix;
      await mkdirFusePath(fs, destination, { ...controls, mode: 0o700 });
      return rootPath === undefined || rootPath === "/" ? destination : rootPath + destination;
    }),
    readlink: operation("readlink", "re-issue", async (fs, path, args) => {
      assertNoBufferResult("readlink", args[1]);
      const entry = await resolveFusePath(fs, await path(args[0]), {
        ...controls,
        followFinal: false
      });
      try {
        return fsCodec.decode(await core.readlink(entry.ino, controls), encoding(args[1]));
      } finally {
        await entry.forget();
      }
    }),
    realpath: operation("realpath", "re-issue", async (fs, path, args) => {
      assertNoBufferResult("realpath", args[1]);
      const result = await realpathFusePath(fs, await path(args[0]), controls);
      return fsCodec.decode(
        new TextEncoder().encode(
          rootPath === undefined || rootPath === "/" ? result : rootPath + result
        ),
        encoding(args[1])
      );
    }),
    readdir: operation("readdir", "re-issue", async (fs, path, args) => {
      assertNoBufferResult("readdir", args[1]);
      const selected = encoding(args[1]),
        settings = bag(args[1]);
      const recursive = boolean(settings.recursive),
        withFileTypes = boolean(settings.withFileTypes),
        directory = await path(args[0]);
      const entries: (string | SandboxDirent)[] = [];
      const visit = async (current: string, prefix: string): Promise<void> => {
        for (const entry of await readFuseDirectory(fs, current, controls)) {
          const name = fsCodec.decode(entry.name, selected),
            utf8 = new TextDecoder("utf-8", { fatal: true }).decode(entry.name);
          entries.push(
            withFileTypes
              ? {
                  name,
                  parentPath: resolve((rootPath && rootPath !== "/" ? rootPath : "") + current),
                  ...predicates(entry.type)
                }
              : prefix + name
          );
          if (recursive && entry.type === "directory")
            await visit(resolve(current, utf8), prefix + name + "/");
        }
      };
      await visit(directory, "");
      return entries;
    }),
    link: operation("link", "read-side-effect", async (fs, path, args) => {
      await linkFusePath(fs, await path(args[0]), await path(args[1]), controls);
    }),
    symlink: operation("symlink", "read-side-effect", async (fs, path, args) => {
      if (
        args[2] !== undefined &&
        args[2] !== "file" &&
        args[2] !== "dir" &&
        args[2] !== "junction"
      )
        throw new TypeError("Invalid symlink type");
      const target = args[0] as string,
        destination = await path(args[1]);
      if (rootPath !== undefined) {
        if (isAbsolute(target)) {
          if (!isPathWithin(rootPath, target))
            throw createAccessDeniedError("symlink", target, readPath(cwd, args[1]));
          throw new FsError("ENOTSUP", { syscall: "symlink", path: target });
        }
        const parent = await resolveFusePath(fs, dirname(destination), controls);
        try {
          const canonical = new TextDecoder("utf-8", { fatal: true }).decode(
            parent.canonicalPath.bytes()
          );
          let depth = canonical.split("/").filter(Boolean).length;
          for (const component of target.split("/")) {
            if (component === "..") {
              if (!depth) throw createAccessDeniedError("symlink", target);
              depth--;
            } else if (component && component !== ".") depth++;
          }
          try {
            const checked = await resolveFusePath(fs, `${canonical}/${target}`, controls);
            await checked.forget();
          } catch (error) {
            options.signal?.throwIfAborted();
            if (getOwnErrorCode(error) !== "ENOENT") throw error;
          }
        } finally {
          await parent.forget();
        }
      }
      await symlinkFusePath(fs, target, destination, controls);
    }),
    rename: operation("rename", "read-side-effect", async (fs, path, args) => {
      await renameFusePath(fs, await path(args[0]), await path(args[1]), controls);
    }),
    rm: operation("rm", "read-side-effect", async (fs, path, args) => {
      const settings = bag(args[1]);
      await removeFusePath(fs, await path(args[0]), {
        ...controls,
        recursive: boolean(settings.recursive),
        force: boolean(settings.force)
      });
    }),
    rmdir: operation("rmdir", "read-side-effect", async (fs, path, args) => {
      const settings = bag(args[1]);
      if (boolean(settings.recursive))
        await removeFusePath(fs, await path(args[0]), { ...controls, recursive: true });
      else await rmdirFusePath(fs, await path(args[0]), controls);
    }),
    copyFile: operation("copyFile", "read-side-effect", async (fs, path, args) => {
      await copy(fs, await path(args[0]), await path(args[1]), args[2] as number | undefined);
    }),
    cp: operation("cp", "read-side-effect", async (fs, path, args) => {
      if (rootPath !== undefined) assertRootCanConfineOptions("cp", args);
      const settings = bag(args[2]);
      const recursive = boolean(settings.recursive),
        dereference = boolean(settings.dereference),
        force = boolean(settings.force, true),
        errorOnExist = boolean(settings.errorOnExist),
        preserveTimestamps = boolean(settings.preserveTimestamps);
      boolean(settings.verbatimSymlinks);
      const source = await path(args[0]),
        destination = await path(args[1]);
      if (isPathWithin(source, destination))
        throw new FsError("EINVAL", { path: source, dest: destination });
      const ancestors = new Set<import("@poe-code/safe-fs/runtime-core").FuseInode>();
      const visit = async (from: string, to: string): Promise<void> => {
        const entry = await resolveFusePath(fs, from, { ...controls, followFinal: dereference });
        const attr = entry.attr;
        try {
          if (ancestors.has(entry.ino)) throw new FsError("ELOOP", { path: from });
          ancestors.add(entry.ino);
          if (attr.type === "directory") {
            if (!recursive) throw new FsError("EISDIR", { path: from });
            await mkdirFusePath(fs, to, {
              ...controls,
              recursive: true,
              mode: (attr.mode ?? 0o777) & 0o7777
            });
            for (const entry of await readFuseDirectory(fs, from, controls)) {
              const name = new TextDecoder("utf-8", { fatal: true }).decode(entry.name);
              await visit(resolve(from, name), resolve(to, name));
            }
          } else {
            let exists = false;
            try {
              await statFusePath(fs, to, { ...controls, followFinal: false });
              exists = true;
            } catch (error) {
              if (getOwnErrorCode(error) !== "ENOENT") throw error;
            }
            if (exists && !force) {
              if (errorOnExist) throw new FsError("EEXIST", { path: to });
              return;
            }
            if (attr.type === "symlink") {
              const target = await readlinkFusePath(fs, from, controls);
              if (exists) await removeFusePath(fs, to, controls);
              await symlinkFusePath(
                fs,
                settings.verbatimSymlinks ? target : resolve(dirname(from), target),
                to,
                controls
              );
            } else await copy(fs, from, to, settings.mode as number | undefined);
            if (preserveTimestamps && attr.type !== "symlink")
              await setattrFusePath(
                fs,
                to,
                {
                  ...(attr.atimeNs === undefined ? {} : { atimeNs: attr.atimeNs }),
                  ...(attr.mtimeNs === undefined ? {} : { mtimeNs: attr.mtimeNs })
                },
                controls
              );
          }
        } finally {
          ancestors.delete(entry.ino);
          await entry.forget();
        }
      };
      const sourceEntry = await resolveFusePath(fs, source, {
        ...controls,
        followFinal: dereference
      });
      try {
        const target = await resolveFusePublicationTarget(fs, destination, controls);
        try {
          if (
            sourceEntry.attr.type === "directory" &&
            (target.parent === sourceEntry.ino ||
              target.ancestors.some((binding) => binding.ino === sourceEntry.ino))
          )
            throw new FsError("EINVAL", { path: source, dest: destination });
        } finally {
          await target.forget();
        }
      } finally {
        await sourceEntry.forget();
      }
      await visit(source, destination);
    }),
    constants: { F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1, COPYFILE_EXCL: 1 }
  };
  return Object.assign(methods, {
    default: methods,
    promises: methods
  }) as unknown as FsModuleExports;
}

// The module forwards node's error rather than translating it, which makes node's answer the
// module's answer and node's answer the platform's. That holds across darwin and linux — the
// errno differs, the code and the message do not — and stops holding on win32: node answers a
// different code there, a path carries a drive letter root confinement has no rule for, and a
// symlink needs a privilege a script cannot hold. Rather than half-support it, the module
// refuses to build there, and refuses it here so an embedder is told before a script runs.
//
// Only win32 is named. Every other platform node runs on is POSIX and fails the way the
// recorded two do, and a platform whose truth nobody has recorded is reported by the
// conformance suite rather than guessed at by a guard here.
function assertSupportedPlatform(): void {
  if (hostPlatform !== "win32") {
    return;
  }

  throw new Error(
    "SafeJS's fs module does not support win32: node's fs answers a different code there (EPERM or UNKNOWN where darwin and linux answer EISDIR or ENOTEMPTY), a path carries a drive letter that root confinement has no rule for, and a symlink needs a privilege a script cannot hold. Run on darwin or linux, or build a host module for the surface you need."
  );
}

function bind<Name extends FsOperationName>(
  fs: FsImplementation,
  name: Name,
  policy: PendingHostCallPolicyMode
): FsImplementation[Name] {
  return declare(name, policy, (...args: readonly unknown[]) =>
    invoke(fs, name, args)
  ) as FsImplementation[Name];
}

function bindStringResult<Name extends "readFile" | "readlink" | "realpath" | "mkdtemp">(
  fs: FsImplementation,
  name: Name,
  policy: PendingHostCallPolicyMode = "re-issue"
): FsModule[Name] {
  return declare(name, policy, async (...args: readonly unknown[]) => {
    assertNoBufferResult(name, args[1]);
    return (await invoke(fs, name, args)) as string;
  }) as FsModule[Name];
}

function bindReaddir(fs: FsImplementation): FsModule["readdir"] {
  return declare("readdir", "re-issue", async (...args: readonly unknown[]) => {
    assertNoBufferResult("readdir", args[1]);
    const entries = (await invoke(fs, "readdir", args)) as ReadonlyArray<string | Dirent>;
    return entries.map((entry) => (typeof entry === "string" ? entry : toSandboxDirent(entry)));
  }) as FsModule["readdir"];
}

function bindStat<Name extends "stat" | "lstat">(fs: FsImplementation, name: Name): FsModule[Name] {
  return declare(name, "re-issue", async (...args: readonly unknown[]) => {
    assertNoBigIntResult(name, args[1]);
    return toSandboxStats((await invoke(fs, name, args)) as Stats);
  }) as FsModule[Name];
}

// Every exported operation is declared here, which makes this the one place that
// can promise node's argument validation runs first: before an unsupported result
// is refused, and before a root rewrites the path node would have blamed.
function declare<TOperation extends FsHostOperation>(
  name: FsOperationName,
  policy: PendingHostCallPolicyMode,
  operation: TOperation
): TOperation {
  // async so a refused argument rejects rather than throwing at the call site:
  // every node:fs/promises function answers with a promise either way.
  const validated = async (...args: readonly unknown[]): Promise<unknown> => {
    FS_PATH_ARGUMENTS[name].forEach((argument, index) =>
      assertSupportedPath(name, argument, args[index])
    );
    assertSupportedOptions(name, args);

    return await operation(...args);
  };

  Object.defineProperty(validated, "name", { value: name });
  declareHostOperation(validated, policy);
  return validated as TOperation;
}

function invoke(fs: FsImplementation, name: FsOperationName, args: readonly unknown[]): unknown {
  return Reflect.apply(fs[name] as (...operationArgs: readonly unknown[]) => unknown, fs, args);
}

// Wraps every operation so its path arguments resolve against root and are proven
// to stay inside it. The wrapped operations keep node's own signatures and
// results, so the bindings above are unaware a root is in play.
// Share the queue across rooted modules using the same backend, including roots
// that overlap. External host mutations still require backend-level confinement.
const rootedFsOperations = new WeakMap<object, Promise<void>>();

function makeRootedFs(
  fs: FsImplementation,
  root: string,
  maxSymlinkFollows = Infinity
): FsImplementation {
  if (root.trim().length === 0) {
    throw new Error("fs module root must be a non-empty string.");
  }

  const resolvedRoot = root;
  const rooted: Record<string, FsHostOperation> = {};
  const backend = fs;

  for (const name of Object.keys(FS_SYSCALLS) as FsOperationName[]) {
    rooted[name] = async (...args: readonly unknown[]) => {
      assertRootCanConfineOptions(name, args);
      const previous = rootedFsOperations.get(backend);
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      rootedFsOperations.set(backend, pending);
      await previous;
      try {
        // Hold the queue through the backend promise, not just path admission:
        // a relative symlink can change targets when another guest renames it.
        return await invoke(
          fs,
          name,
          await resolvePathArguments(fs, resolvedRoot, name, args, maxSymlinkFollows)
        );
      } finally {
        release();
        if (rootedFsOperations.get(backend) === pending) {
          rootedFsOperations.delete(backend);
        }
      }
    };
  }

  return rooted as unknown as FsImplementation;
}

// Refuses the one option a root cannot confine, before any path is resolved so a refused
// call writes nothing. node reads dereference off its own defaults with a spread and
// validates it as a boolean, so only `true` asks for the copy that escapes.
function assertRootCanConfineOptions(name: FsOperationName, args: readonly unknown[]): void {
  if (name !== "cp") {
    return;
  }

  const options = args[FS_OPTION_SURFACE.cp.argument];

  if (isObjectLike(options) && (options as { dereference?: unknown }).dereference === true) {
    throw createUnsupportedOptionError("cp", "dereference", ROOT_REFUSED_DEREFERENCE_REASON);
  }
}

async function resolvePathArguments(
  fs: FsImplementation,
  root: string,
  name: FsOperationName,
  args: readonly unknown[],
  maxSymlinkFollows = Infinity
): Promise<readonly unknown[]> {
  const canonicalRoot = await resolveCanonicalPath(
    readCanonicalPathFs(fs),
    resolve(root),
    maxSymlinkFollows
  );
  const base = canonicalRoot;
  const resolved = [...args];

  if (name === "symlink") {
    // node stores a symlink's target verbatim and resolves a relative target
    // against the link's own directory, so only the link path is rewritten while
    // the target is checked as the link's directory would see it.
    const linkPath = readPath(base, args[1]);
    const targetPath = readPath(dirname(linkPath), args[0]);
    resolved[1] = linkPath;
    const parent = await invoke(fs, "realpath", [dirname(linkPath)]);
    const checkedTarget = isAbsolute(args[0] as string)
      ? (args[0] as string)
      : `${parent as string}${sep}${args[0] as string}`;
    await assertInsideRoot(
      fs,
      canonicalRoot,
      name,
      [checkedTarget, linkPath],
      [targetPath, linkPath],
      maxSymlinkFollows
    );
    return resolved;
  }

  const paths = FS_PATH_ARGUMENTS[name].map((_, index) => {
    const path = readPath(base, args[index]);
    resolved[index] = path;
    return path;
  });

  await assertInsideRoot(fs, canonicalRoot, name, paths, paths, maxSymlinkFollows);
  if (name === "mkdtemp") {
    const prefix = args[0] as string;
    const absolutePrefix = isAbsolute(prefix) ? prefix : `${base}${sep}${prefix}`;
    const parent = absolutePrefix.endsWith(sep) ? absolutePrefix : dirname(absolutePrefix);
    await assertInsideRoot(fs, canonicalRoot, name, [parent], paths, maxSymlinkFollows);
    resolved[0] = absolutePrefix;
  }
  return resolved;
}

// paths carries the operation's path arguments in node's order, so a denial names
// the whole attempted call even when only one of them escapes.
async function assertInsideRoot(
  fs: FsImplementation,
  canonicalRoot: string,
  name: FsOperationName,
  paths: readonly string[],
  reportedPaths: readonly string[] = paths,
  maxSymlinkFollows = Infinity
): Promise<void> {
  for (const path of paths) {
    if (await escapesRoot(fs, canonicalRoot, path, maxSymlinkFollows)) {
      throw createAccessDeniedError(name, reportedPaths[0]!, reportedPaths[1]);
    }
  }
}

async function escapesRoot(
  fs: FsImplementation,
  canonicalRoot: string,
  path: string,
  maxSymlinkFollows = Infinity
): Promise<boolean> {
  const canonicalPath = await resolveCanonicalPath(
    readCanonicalPathFs(fs),
    path,
    maxSymlinkFollows
  );

  return !(await containsPath(readStat(fs), canonicalRoot, canonicalPath));
}

// realpath and readlink are handed over as bound calls: the injected implementation
// may keep them as methods that need their own receiver, and node's overloads widen
// both results to Buffer, which only the no-encoding calls used here can never
// return.
function readCanonicalPathFs(fs: FsImplementation): CanonicalPathFs {
  return {
    realpath: async (path) => (await invoke(fs, "realpath", [path])) as string,
    readlink: async (path) => (await invoke(fs, "readlink", [path])) as string
  };
}

// Bound for the same reason as realpath above. Only dev and ino are read: they are
// the filesystem's own answer for which file a path names.
function readStat(fs: FsImplementation): Stat {
  return async (path) => (await invoke(fs, "stat", [path])) as Stats;
}

// node accepts a string, a Buffer, or a URL, and rejects everything else before it
// touches the filesystem. The module has to raise these itself rather than leave
// them to the injected implementation: a root rewrites the path first, and an
// injected implementation is free to validate differently — memfs reads a
// NUL-bearing path as a missing file and takes an integer as a descriptor.
function assertSupportedPath(name: FsOperationName, argument: string, value: unknown): void {
  if (typeof value === "string") {
    if (value.includes(NULL_BYTE)) {
      throw createNullByteError(argument, value);
    }

    return;
  }

  const form = readUnsupportedPathForm(value);

  throw form === undefined
    ? createInvalidPathTypeError(argument, value)
    : createUnsupportedPathError(name, argument, form);
}

// The path forms node accepts and the sandbox cannot spell. An integer is not one
// of them: fs/promises has no descriptor path form, so node blames an integer's
// type like any other non-string and so does the module.
function readUnsupportedPathForm(value: unknown): string | undefined {
  if (value instanceof Uint8Array) {
    return "a Buffer or Uint8Array";
  }

  return value instanceof URL ? "a URL" : undefined;
}

// Shaped exactly like node's own ERR_INVALID_ARG_VALUE for a NUL-bearing path,
// down to inspecting the offending value the way node does.
function createNullByteError(argument: string, value: string): TypeError {
  const error: SystemError = new TypeError(
    `The argument '${argument}' must be a string, Uint8Array, or URL without null bytes. Received ${inspect(value)}`
  );

  error.code = INVALID_ARGUMENT_CODE;
  return error;
}

// Shaped exactly like node's own ERR_INVALID_ARG_TYPE for a path it cannot read.
function createInvalidPathTypeError(argument: string, value: unknown): TypeError {
  const error: SystemError = new TypeError(
    `The "${argument}" argument must be of type string or an instance of Buffer or URL. Received ${describeReceivedValue(value)}`
  );

  error.code = INVALID_ARGUMENT_TYPE_CODE;
  return error;
}

function createUnsupportedPathError(
  name: FsOperationName,
  argument: string,
  form: string
): TypeError {
  return new TypeError(
    `fs.${name} cannot accept ${form} as the '${argument}' argument inside SafeJS; pass the path as a string.`
  );
}

// Ports node's own determineSpecificType (lib/internal/errors.js), which shapes the
// "Received ..." tail of every ERR_INVALID_ARG_TYPE message. node spells out each
// primitive case by hand; inspect already answers with the same text for all of
// them, down to -0, NaN, and a bigint's n suffix.
function describeReceivedValue(value: unknown): string {
  if (value === null || value === undefined) {
    return String(value);
  }

  if (typeof value === "function") {
    return `function ${value.name}`;
  }

  if (typeof value === "object") {
    const constructorName = value.constructor?.name;

    return constructorName === undefined
      ? inspect(value, { depth: -1 })
      : `an instance of ${constructorName}`;
  }

  return `type ${typeof value} (${inspect(value)})`;
}

// Every path argument reaches this already proven to be a NUL-free string: each
// operation is validated as it is declared, before a root gets to rewrite it.
function readPath(base: string, value: unknown): string {
  const path = value as string;

  return isAbsolute(path) ? resolve(path) : resolve(base, path);
}

// Shaped exactly like the system error node raises for a refused path, so a
// script's `error.code` branch reads the same against SafeJS and against node.
function createAccessDeniedError(name: FsOperationName, path: string, dest?: string): SystemError {
  const syscall = FS_SYSCALLS[name];
  const target = dest === undefined ? `'${path}'` : `'${path}' -> '${dest}'`;
  const error: SystemError & { dest?: string } = new Error(
    `${ACCESS_DENIED_CODE}: ${ACCESS_DENIED_MESSAGE}, ${syscall} ${target}`
  );

  error.code = ACCESS_DENIED_CODE;
  error.errno = ACCESS_DENIED_ERRNO;
  error.syscall = syscall;
  error.path = path;

  if (dest !== undefined) {
    error.dest = dest;
  }

  return error;
}

// node ignores an option key it does not know, which leaves a script unable to tell
// an option it honoured from one it dropped. Every key is answered for here: refused
// by name with the reason, or proven to be one node forwards.
function assertSupportedOptions(name: FsOperationName, args: readonly unknown[]): void {
  // Widened to every operation for the lookup: the table only holds the ones node
  // gives an options bag.
  const surface: FsOptionSurface | undefined = (
    FS_OPTION_SURFACE as Partial<Record<FsOperationName, FsOptionSurface>>
  )[name];

  // An operation with no options bag, or an options argument node reads as an
  // encoding or a mode rather than a bag: node validates the value itself.
  if (surface === undefined || !isObjectLike(args[surface.argument])) {
    return;
  }

  const options = args[surface.argument] as object;

  // `in` rather than an enumeration: node reads an option by name, so a refused one
  // counts however it is spelled — own or inherited, enumerable or not. An
  // enumeration would answer for the keys a script wrote and miss the ones node
  // would still honour, which is the one way a refusal here could be bypassed.
  for (const option of surface.refused) {
    if (option in options) {
      throw createUnsupportedOptionError(name, option, REFUSED_OPTION_REASONS[option]);
    }
  }

  // Unknown keys are the ones node cannot be asked about, so they are enumerated
  // instead: for...in reads the own and inherited enumerable keys a script can
  // plausibly have written, which is where a typo for an option node does declare
  // shows up. Walking every own key of the whole chain would reach Object.prototype
  // and refuse `toString` on every options bag.
  for (const option in options) {
    if (!surface.honoured.includes(option)) {
      throw createUnsupportedOptionError(name, option, UNKNOWN_OPTION_REASON);
    }
  }
}

function assertNoBufferResult(operation: keyof typeof BUFFER_BY_DEFAULT, options: unknown): void {
  if (readsBuffer(options, BUFFER_BY_DEFAULT[operation])) {
    throw createUnsupportedCapabilityError(
      operation,
      "return a Buffer",
      'pass a string encoding such as "utf8"'
    );
  }
}

function assertNoBigIntResult(operation: FsOperationName, options: unknown): void {
  if (isObjectLike(options) && (options as { bigint?: unknown }).bigint === true) {
    throw createUnsupportedCapabilityError(
      operation,
      "return BigInt fields",
      "omit bigint and read the *Ms timestamps instead"
    );
  }
}

function createUnsupportedOptionError(
  operation: FsOperationName,
  option: string,
  reason: string
): TypeError {
  return createUnsupportedCapabilityError(operation, `honour the '${option}' option`, reason);
}

// The one shape every capability SafeJS cannot offer is refused with, so a script
// reads the same sentence whichever option, encoding, or field it reached for.
function createUnsupportedCapabilityError(
  operation: FsOperationName,
  capability: string,
  remedy: string
): TypeError {
  return new TypeError(`fs.${operation} cannot ${capability} inside SafeJS; ${remedy}.`);
}

// Only reports the shapes node answers with a Buffer. Anything else — including
// an unknown encoding or a malformed options argument — passes through so node's
// own error surfaces instead of a SafeJS one.
function readsBuffer(options: unknown, bufferByDefault: boolean): boolean {
  if (typeof options === "string") {
    return options === BUFFER_ENCODING;
  }

  if (options === undefined || options === null) {
    return bufferByDefault;
  }

  // node reads the encoding off anything it can hold a property on, so an array or
  // a function is an options object answering with a Buffer rather than a shape
  // node rejects. Everything else is left to node's own ERR_INVALID_ARG_TYPE.
  if (!isObjectLike(options)) {
    return false;
  }

  const { encoding } = options as { encoding?: unknown };

  if (encoding === BUFFER_ENCODING) {
    return true;
  }

  return (encoding === undefined || encoding === null) && bufferByDefault;
}

function toSandboxStats(stats: Stats): SandboxStats {
  const numbers: Record<string, number> = {};

  for (const field of STAT_NUMBER_FIELDS) {
    numbers[field] = stats[field];
  }

  return { ...numbers, ...toFileTypePredicates(stats) } as SandboxStats;
}

function toSandboxDirent(dirent: Dirent): SandboxDirent {
  return {
    name: dirent.name,
    parentPath: dirent.parentPath,
    ...toFileTypePredicates(dirent)
  };
}

// node's predicates read a mode the host object already resolved, so the answers
// are captured here rather than keeping the host object alive behind a closure.
function toFileTypePredicates(source: Stats | Dirent): FileTypePredicates {
  const predicates: Record<string, () => boolean> = {};

  for (const predicate of FILE_TYPE_PREDICATES) {
    const result = source[predicate]();
    predicates[predicate] = () => result;
  }

  return predicates as FileTypePredicates;
}

function isObjectLike(value: unknown): boolean {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}
