import { FsError, isErrnoCode, isFsError } from "@poe-code/safe-fs/contracts";
import { Reader, Writer } from "./fuse-wire.js";
import { guestSource } from "./fuse-sources.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
const drivers = new WeakMap();

function diagnostic(error) {
  return isFsError(error) ? error.message : "EIO: FUSE operation failed";
}

export function createFuseImports(suspendingCallback) {
  let x, top, nextSource = 1, backgroundYields = 0;
  const sources = new Map(), waiters = new Map(), callsByCell = new Map(), sleepWaiters = new Map();
  let active;
  const context = {
    enter(cell) { const previous = active; active = cell; return previous; },
    calls: callsByCell,
    signal(cell) { return callsByCell.get(cell)?.signal; },
    capture(error, cell = active) {
      const errors = callsByCell.get(cell)?.errors;
      if (!errors) return undefined;
      const marker = (isFsError(error) ? error.code : "EIO") + ":fuse-host:" + cell.toString(16) + ":" + errors.size.toString(16);
      errors.set(marker, error);
      return marker;
    },
  };
  const hasJspi = typeof WebAssembly.Suspending === "function" && typeof WebAssembly.promising === "function";
  // Each suspended Rust frame contains live locals in linear memory. Restore
  // them on the exact resumed Wasm stack before the guest sees its reply.
  const suspend = (run, resume) => {
    if (!hasJspi) return () => { throw new FsError("ENOTSUP", { syscall: "fuse" }); };
    const calls = new Map();
    return suspendingCallback(async (a, b, c, id) => {
      if (calls.has(id)) throw new Error("Duplicate suspended FUSE call");
      const sp = x.__stack_pointer.value;
      const call = { sp, active, stack: new Uint8Array(x.memory.buffer.slice(sp, top)) };
      calls.set(id, call);
      x.__stack_pointer.value = top;
      active = undefined;
      try { call.value = await run(a, b, c, call.active ?? null); }
      catch (error) { call.error = error; call.failed = true; }
    }, (a, b, c, id) => {
      const call = calls.get(id);
      calls.delete(id);
      new Uint8Array(x.memory.buffer, call.sp, call.stack.length).set(call.stack);
      x.__stack_pointer.value = call.sp;
      active = call.active;
      return resume(call, a, b, c);
    });
  };
  const reply = (call, pointer) => {
    const bytes = call.failed ? encoder.encode(context.capture(call.error) ?? diagnostic(call.error)) : call.value;
    const address = bytes.byteLength ? x.safe_bash_alloc(bytes.byteLength) >>> 0 : 0;
    if (bytes.byteLength) new Uint8Array(x.memory.buffer, address, bytes.byteLength).set(bytes);
    const mem = new DataView(x.memory.buffer);
    mem.setUint32(pointer >>> 0, address, true);
    mem.setUint32((pointer >>> 0) + 4, bytes.byteLength, true);
    return call.failed ? -1 : 0;
  };
  const imports = {
    wake_sleep(token) { for (const wake of sleepWaiters.get(token >>> 0) ?? []) wake(); },
    start_background(task) {
      if (!hasJspi) return -1;
      queueMicrotask(() => { void WebAssembly.promising(x.safe_bash_background_run)(task); });
      return 0;
    },
    yield_background: suspend(() => ++backgroundYields % 64 === 0 ? new Promise(resolve => setTimeout(resolve, 0)) : Promise.resolve(), call => {
      if (call.failed) throw call.error;
      return 0;
    }),
    wait_fuse: suspend(id => new Promise(resolve => waiters.set(id, resolve)), call => {
      if (call.failed) throw call.error;
      return 0;
    }),
    wake_fuse(id) {
      const resolve = waiters.get(id);
      waiters.delete(id);
      resolve?.();
    },
    fuse_source: suspend(async (id, action) => {
      const producer = sources.get(id >>> 0);
      if (!producer) throw new FsError("EBADF", { syscall: "publish" });
      const out = new Writer();
      if (action === 0) {
          const result = await producer.next();
          out.bool(!result.done);
          if (!result.done) out.bytes(result.value);
      } else if (action === 1) await producer.close();
      else throw new FsError("EINVAL", { syscall: "publish" });
      return out.finish();
    }, (call, _id, _action, pointer) => reply(call, pointer)),
  };
  return {
    imports,
    attach(exports) {
      x = exports;
      top = x.__stack_pointer.value;
      drivers.set(x, {
        hasJspi, suspend, reply, context, sleepWaiters,
        source(source, signal) {
          if (!hasJspi) throw new FsError("ENOTSUP", { syscall: "publish" });
          if (nextSource > 0xffffffff) throw new FsError("ENOSPC", { syscall: "publish" });
          const id = nextSource++, producer = guestSource(source, signal);
          sources.set(id, producer);
          return { id, async retire() { sources.delete(id); await producer.close(); } };
        },
      });
    },
  };
}

export function fuseDriver(shell) { return drivers.get(shell.exports); }

export function nativeRequest(shell, data, signal, synchronous = false, invoke = shell.exports.safe_bash_fuse_request, viewScope = 0n) {
  signal?.throwIfAborted();
  const x = shell.exports, driver = fuseDriver(shell);
  const input = shell._allocBytes(data);
  let cell, answer;
  const errors = new Map();
  const cancel = () => x.safe_bash_fuse_cancel(cell.ptr);
  const cleanup = () => {
    signal?.removeEventListener("abort", cancel);
    if (answer) shell._freeBytes(answer);
    if (cell) { driver.context.calls.delete(cell.ptr); shell._freeBytes(cell); }
    errors.clear();
    shell._freeBytes(input);
  };
  const receive = length => {
    const ptr = new DataView(x.memory.buffer).getUint32(cell.ptr >>> 0, true);
    answer = { ptr, len: Math.abs(length) };
    if (answer.len && !ptr) throw new FsError("EIO", { syscall: "fuse" });
    const value = new Uint8Array(x.memory.buffer, ptr, answer.len).slice();
    if (length < 0) {
      const message = decoder.decode(value);
      if (errors.has(message)) throw errors.get(message);
      const code = message.split(":", 1)[0];
      if (code === "ECANCELED") signal?.throwIfAborted();
      const syscall = invoke === x.safe_bash_fuse_request ? new Reader(data).string() : "seed";
      throw new FsError(isErrnoCode(code) ? code : "EIO", { syscall, message: message.slice(message.indexOf(":") + 1).trim() });
    }
    return value;
  };
  try {
    cell = shell._allocBytes(new Uint8Array(4));
    signal?.addEventListener("abort", cancel, { once: true });
    const args = [shell.sessionId, input.ptr, input.len, cell.ptr, viewScope];
    driver.context.calls.set(cell.ptr, { errors, signal });
    const previous = driver.context.enter(cell.ptr);
    try {
      if (synchronous || !driver.hasJspi) {
        const value = receive(invoke(...args));
        cleanup();
        return value;
      }
      driver.request ??= WebAssembly.promising(x.safe_bash_fuse_request);
      return driver.request(...args).then(receive).finally(cleanup);
    } finally { driver.context.enter(previous); }
  } catch (error) { cleanup(); throw error; }
}
