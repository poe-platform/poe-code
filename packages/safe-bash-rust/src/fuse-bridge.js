import { BytePath, FsError } from "@poe-code/safe-fs/contracts";
import { scopeFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { fuseDriver, nativeRequest } from "./fuse-driver.js";
import { fuseReferences } from "./fuse-refs.js";
import { decodeResult, encodeRequest, requestArity, Writer } from "./fuse-wire.js";

const encoder = new TextEncoder();
const noSignal = new AbortController().signal;
const operations = ["lookup", "forget", "sameInode", "access", "getattr", "getpath", "getxattr", "listxattr", "ioctl", "open", "read", "write", "append", "flush", "fsync", "release",
  "opendir", "readdir", "releasedir", "readlink", "seekEnd", "probeRead", "fileInfo", "create", "createAnonymous", "mkdir", "setattr", "rename", "symlink", "link",
  "unlink", "rmdir", "checkEntries", "publish", "publishSymlink", "removeRecursive", "removeTree", "prepareTreeCleanup", "checkTreeCleanup", "trashPut", "trashList", "trashRestore"];
const wireOptions = new Set(["access", "open", "write", "append", "release", "create", "mkdir", "setattr", "rename", "symlink", "link", "unlink", "rmdir",
  "checkEntries", "publish", "publishSymlink", "removeRecursive", "removeTree", "prepareTreeCleanup"]);
const cleanup = new Set(["forget", "release", "releasedir"]);
function swapSetattr(args) { [args[1], args[2]] = [args[2], args[1]]; }

function retainedView(requestFrame, registerSource, rootBytes, limitBytes, owned, stopExecutions) {
  const refs = fuseReferences(false, invoke);
  async function invoke(op, args, options) {
    let source;
    if (op === "publish") {
      if (!registerSource) throw new FsError("ENOTSUP", { syscall: "publish" });
      source = registerSource(args[2], options?.signal);
      args[2] = source.id;
    }
    try {
      if (op === "setattr") swapSetattr(args);
      const frame = encodeRequest(op, args, refs);
      const data = await requestFrame(frame, { signal: options?.signal });
      const result = decodeResult(op, data, refs);
      refs.acquire(op, args, result);
      return op === "getpath" ? new BytePath(result) : result;
    } finally {
      if (cleanup.has(op)) refs.retire(op, args);
      if (source) await source.retire();
    }
  }
  const root = decodeResult("root", rootBytes, refs);
  const limits = decodeResult("pathLimits", limitBytes, refs);
  refs.root(root);
  const raw = { root };
  if (limits.maxPathBytes !== 0xffffffff || limits.maxPathComponents !== 0xffffffff) {
    raw.pathLimits = {
      ...(limits.maxPathBytes !== 0xffffffff && { maxPathBytes: limits.maxPathBytes }),
      ...(limits.maxPathComponents !== 0xffffffff && { maxPathComponents: limits.maxPathComponents }),
    };
  }
  for (const op of operations) {
    raw[op] = (...args) => invoke(op, args, args[requestArity(op) - Number(wireOptions.has(op))]);
  }
  const view = scopeFuseFileSystem(raw, () => {}, noSignal);
  let closing;
  return Object.create(view, { destroy: { value() {
    if (!closing) {
      const forks = stopExecutions?.();
      const drain = view.destroy();
      closing = (async () => {
        try { await forks; await drain; }
        finally {
          try { if (owned) await invoke("destroy", []); }
          finally { await refs.close(!owned); }
        }
      })();
    }
    return closing;
  } } });
}

export async function createFuseFileSystem(request, registerSource) {
  const root = await request(encodeRequest("root", []), {});
  const limits = await request(encodeRequest("pathLimits", []), {});
  return retainedView(request, registerSource, root, limits, false);
}

export function nativeFuseView(shell, owned, stopExecutions) {
  const read = op => nativeRequest(shell, encodeRequest(op, []), undefined, true);
  return retainedView((frame, { signal }) => nativeRequest(shell, frame, signal), fuseDriver(shell).source,
    read("root"), read("pathLimits"), owned, stopExecutions);
}

export function companionFuseView(fs, ready, signal) {
  const borrowed = { root: fs.root, pathLimits: fs.pathLimits };
  for (const op of operations) {
    if (typeof fs[op] === "function") borrowed[op] = async (...args) => { await ready(); return fs[op](...args); };
  }
  return scopeFuseFileSystem(borrowed, () => {}, signal);
}

export function seedNative(shell, options) {
  const writer = new Writer();
  const dirs = options.directories ?? [], files = Object.entries(options.files ?? {}), links = Object.entries(options.symlinks ?? {});
  writer.u32(dirs.length);
  for (const path of dirs) writer.string(path);
  writer.u32(files.length);
  for (const [path, file] of files) {
    const entry = typeof file === "string" || file instanceof Uint8Array ? { content: file } : file;
    writer.string(path);
    writer.bytes(typeof entry.content === "string" ? encoder.encode(entry.content) : entry.content);
    writer.u32(entry.mode ?? 0o666);
    writer.bool(entry.mtime !== undefined);
    if (entry.mtime !== undefined) writer.i128(BigInt(entry.mtime.getTime()) * 1_000_000n);
  }
  writer.u32(links.length);
  for (const [path, target] of links) { writer.string(path); writer.string(target); }
  writer.string(options.cwd ?? "/workspace");
  nativeRequest(shell, writer.finish(), undefined, true, shell.exports.safe_bash_seed);
}
