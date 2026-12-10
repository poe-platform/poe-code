import { BytePath, FsError } from "@poe-code/safe-fs/contracts";
import { scopeFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { fuseDriver, nativeRequest } from "./fuse-driver.js";
import { fuseReferences } from "./fuse-refs.js";
import { decodeResult, encodeRequest, requestArity, Writer } from "./fuse-wire.js";

const encoder = new TextEncoder();
const operations = ["lookup", "forget", "sameInode", "access", "getattr", "getpath", "getxattr", "listxattr", "ioctl", "open", "openSnapshot", "openReadRange", "read", "write", "append", "flush", "fsync", "release",
  "opendir", "readdir", "fsyncdir", "releasedir", "readlink", "confirmFollow", "seekEnd", "probeRead", "fileInfo", "create", "createAnonymous", "mkdir", "setattr", "rename", "symlink", "link", "checkLink",
  "unlink", "rmdir", "checkEntries", "publish", "publishBatch", "publishSymlink", "removeRecursive", "removeTree", "prepareTreeCleanup", "checkTreeCleanup", "trashPut", "trashList", "trashRestore"];
const wireOptions = new Set(["getattr", "access", "open", "write", "append", "release", "create", "mkdir", "setattr", "rename", "symlink", "link", "unlink", "rmdir",
  "checkEntries", "publish", "publishBatch", "publishSymlink", "removeRecursive", "removeTree", "prepareTreeCleanup"]);
const cleanup = new Set(["forget", "release", "releasedir"]);
function swapSetattr(args) { [args[1], args[2]] = [args[2], args[1]]; }

function retainedView(requestFrame, registerSource, rootBytes, limitBytes, owned, domains, stopExecutions) {
  const refs = fuseReferences(false, invoke, domains);
  async function invoke(op, args, options) {
    const sources = [];
    const register = source => {
      if (!registerSource) throw new FsError("ENOTSUP", { syscall: op });
      const producer = registerSource(source, options?.signal);
      sources.push(producer);
      return producer.id;
    };
    try {
      if (op === "publish") args[2] = register(args[2]);
      if (op === "publishBatch") args[0] = args[0].map(file => ({ ...file, source: register(file.source) }));
      if (op === "setattr") swapSetattr(args);
      let frame;
      try { frame = encodeRequest(op, args, refs); }
      catch (error) {
        if (error instanceof RangeError || error instanceof TypeError) {
          throw new FsError("EINVAL", { syscall: op, message: error.message });
        }
        throw error;
      }
      const data = await requestFrame(frame, { signal: options?.signal });
      const result = decodeResult(op, data, refs);
      refs.acquire(op, args, result);
      return op === "getpath" ? new BytePath(result) : result;
    } finally {
      if (cleanup.has(op)) refs.retire(op, args);
      if (sources.length) {
        // Rust has settled the operation. A repeated iterator close cannot
        // replace its primary failure or its committed publication receipt.
        await Promise.allSettled(sources.map(async producer => producer.retire()));
      }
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
  const view = scopeFuseFileSystem(raw, () => {}, new AbortController().signal);
  const retireView = view.destroy.bind(view);
  let closing;
  view.destroy = () => {
    if (closing) return closing;
    let complete, reject;
    closing = new Promise((resolve, refuse) => { complete = resolve; reject = refuse; });
    const forks = stopExecutions?.();
    const drain = retireView();
    void (async () => {
      const failures = [];
      for (const job of await Promise.allSettled([forks, drain])) {
        if (job.status === "rejected") failures.push(job.reason);
      }
      if (owned) { try { await invoke("destroy", []); } catch (error) { failures.push(error); } }
      try { await refs.close(!owned); } catch (error) { failures.push(error); }
      if (failures.length) throw failures[0];
    })().then(complete, reject);
    return closing;
  };
  return view;
}

export async function createFuseFileSystem(request, registerSource) {
  const root = await request(encodeRequest("root", []), {});
  const limits = await request(encodeRequest("pathLimits", []), {});
  return retainedView(request, registerSource, root, limits, false);
}

export function nativeFuseView(shell, owned, domains, stopExecutions, scope = 0n) {
  const root = nativeRequest(shell, encodeRequest("root", []), undefined, true, undefined, scope);
  const viewScope = scope || decodeResult("root", root, { token: (_kind, scope) => scope });
  const request = (frame, signal, sync) => nativeRequest(shell, frame, signal, sync, undefined, viewScope);
  const limits = request(encodeRequest("pathLimits", []), undefined, true);
  return retainedView((frame, { signal }) => request(frame, signal), fuseDriver(shell).source,
    root, limits, owned, domains, stopExecutions);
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
