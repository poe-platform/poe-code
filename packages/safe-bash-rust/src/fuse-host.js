import { BytePath, FsError, isFsError } from "@poe-code/safe-fs/contracts";
import { createDeviceFuseFileSystem, scopeFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { fuseDriver } from "./fuse-driver.js";
import { fuseReferences } from "./fuse-refs.js";
import { hostPublication } from "./fuse-sources.js";
import { decodeRequest, encodeResult } from "./fuse-wire.js";

const unchangedArgs = new Set(["forget", "releasedir", "release", "destroy"]);
const wireOptions = new Set(["getattr", "access", "open", "write", "append", "create", "mkdir", "setattr", "rename", "symlink", "link", "unlink", "rmdir",
  "checkEntries", "publishSymlink", "removeRecursive", "removeTree", "prepareTreeCleanup"]);

export function createExternalFsBinding(shell, backing, options, freeSlots, providedDevices, domains) {
  const x = shell.exports, driver = fuseDriver(shell);
  const devices = providedDevices ? backing : createDeviceFuseFileSystem(backing, undefined, "null");
  const fs = scopeFuseFileSystem(devices, () => {}, options.signal ?? new AbortController().signal);
  const refs = fuseReferences(true, undefined, domains);
  refs.root(fs.root);
  const table = x.__indirect_function_table, slot = freeSlots.pop() ?? table.grow(1);
  let nextStream = 1, closing;
  const streams = new Map();
  const diagnostic = error => {
    if (isFsError(error)) return error.message;
    if (options.signal?.aborted) return "ECANCELED: execution aborted";
    try { options.onInternalError?.(error); } catch { /* Diagnostics cannot replace the operation failure. */ }
    return "EIO: FUSE operation failed";
  };
  const release = () => {
    if (closing) return closing;
    table.set(slot, null); freeSlots.push(slot);
    closing = (async () => {
      const pending = Array.from(streams.values(), stream => stream.stop(new FsError("ECANCELED")));
      streams.clear();
      const results = await Promise.allSettled([...pending, fs.destroy()]);
      if (devices !== backing) results.push(...await Promise.allSettled([devices.destroy()]));
      results.push(...await Promise.allSettled([refs.close()]));
      for (const item of results) if (item.status === "rejected") throw item.reason;
    })();
    return closing;
  };
  function admit(operation) {
    const method = fs[operation];
    if (typeof method !== "function") throw new FsError("ENOTSUP", { syscall: operation });
    return method;
  }
  const run = async (ptr, cell) => {
    const invocation = driver.context.signal(cell);
    const signal = options.signal && invocation ? AbortSignal.any([options.signal, invocation]) : invocation ?? options.signal;
    const mem = new DataView(x.memory.buffer);
    const bytesPtr = mem.getUint32((ptr >>> 0) + 16, true), bytesLen = mem.getUint32((ptr >>> 0) + 20, true);
    const request = new Uint8Array(x.memory.buffer, bytesPtr, bytesLen).slice();
    const { operation: op, args } = decodeRequest(request, refs);
    if (op === "forget" || op === "release" || op === "releasedir") refs.retire(op, args);
    let result;
    if (op === "publishBegin" || op === "publishBatchBegin") {
      const batch = op === "publishBatchBegin";
      const method = admit(batch ? "publishBatch" : "publish");
      if (nextStream > 0xffffffff) throw new FsError("ENOSPC", { syscall: op });
      const stream = nextStream++;
      if (batch && !args[0].every((file, index) => file.source === index)) throw new FsError("EINVAL", { syscall: op });
      const producer = hostPublication(source => batch
        ? method.call(fs, args[0].map((file, index) => ({ ...file, source: source[index] })), { ...args[1], signal })
        : method.call(fs, args[0], args[1], source, { ...args[2], signal }),
        error => driver.context.capture(error, cell) ?? diagnostic(error), batch ? args[0].length : undefined);
      streams.set(stream, producer);
      result = { stream, status: await producer.status() };
      if (result.status.tag >= 2) streams.delete(stream);
    } else if (op === "publishStep" || op === "publishBatchStep") {
      const producer = streams.get(args[0]);
      if (!producer) throw new FsError("EBADF", { syscall: op });
      result = await producer.step(args.at(-1), op === "publishBatchStep" ? args[1] : undefined);
      if (result.tag >= 2) streams.delete(args[0]);
    } else if (op === "restore" || op === "cleanupRemove" || op === "cleanupClose") {
      const lease = refs.takeLease(op === "restore" ? "restore" : "cleanup", args[0]);
      if (op === "restore") await lease.restore();
      else if (op === "cleanupRemove") await lease.remove({ signal });
      else await lease.close();
    } else if (op === "root") result = fs.root;
    else {
      if (op === "setattr") [args[1], args[2]] = [args[2], args[1]];
      if (!unchangedArgs.has(op)) {
        if (wireOptions.has(op)) args[args.length - 1] = { ...args.at(-1), signal };
        else args.push({ signal });
      }
      result = await admit(op).apply(fs, args);
      if (op === "getpath") result = BytePath.prototype.bytes.call(result);
    }
    const bytes = encodeResult(op, result, refs);
    const publication = op === "publishBegin" || op === "publishBatchBegin" ? result.status
      : op === "publishStep" || op === "publishBatchStep" ? result : undefined;
    refs.acquire(op, args, publication?.tag === 2 ? publication.value : result);
    return bytes;
  };
  try {
    table.set(slot, driver.suspend(async (ptr, _reply, _unused, cell) => {
      try { return await run(ptr, cell); }
      catch (error) { if (!isFsError(error) && !options.signal?.aborted) diagnostic(error); throw error; }
    }, (call, _ptr, reply) => driver.reply(call, reply)));
    const key = refs.key("inode", fs.root);
    const bound = value => {
      if (value === undefined || value === Infinity) return 0xffffffff;
      if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("Invalid FUSE path limit");
      return Math.min(value, 0xffffffff);
    };
    return { call:slot, scope:key.scope, rootId:key.id, fsync:Number(typeof devices.fsync === "function"),
      maxPathBytes:bound(devices.pathLimits?.maxPathBytes), maxPathComponents:bound(devices.pathLimits?.maxPathComponents),
      symlinkPublication:Number(typeof devices.publishSymlink === "function"), release };
  } catch (error) { void release(); throw error; }
}

export function bindExternalFs(shell, backing, options, freeSlots, providedDevices, domains) {
  const binding = createExternalFsBinding(shell, backing, options, freeSlots, providedDevices, domains);
  try {
    if (shell.exports.safe_bash_bind_fs(shell.sessionId, binding.call, binding.scope, binding.rootId,
      binding.fsync, binding.maxPathBytes, binding.maxPathComponents, binding.symlinkPublication) !== 0) throw new Error("Could not bind the execution filesystem");
    return binding.release;
  } catch (error) { void binding.release(); throw error; }
}
