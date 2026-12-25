import type { QuickJSAsyncContext, QuickJSHandle } from 'quickjs-emscripten-core';

/** Keep thrown guest values inside QuickJS until diagnostics are rendered. */
export class GuestError extends Error {
  constructor(readonly value: QuickJSHandle, readonly rejection = false) { super('Uncaught guest exception'); }
}

export function unwrapGuestResult(result: Awaited<ReturnType<QuickJSAsyncContext['evalCodeAsync']>>): QuickJSHandle {
  if (result.error) throw new GuestError(result.error);
  return result.value;
}

export function trackPromiseRejections(context: QuickJSAsyncContext): () => void {
  const { memory } = context as unknown as { memory: ReturnType<QuickJSAsyncContext['getMemory']> };
  const enable = memory.module.cwrap('QTS_EnablePromiseRejectionTracker', null, ['number']);
  const take = memory.module.cwrap('QTS_TakeUnhandledRejection', 'number', ['number']) as
    (ctx: typeof memory.ctx.value) => ReturnType<typeof memory.ffi.QTS_NewObject>;
  enable(memory.ctx.value);
  return () => {
    const pointer = take(memory.ctx.value);
    if (!pointer) return;
    const value = memory.heapValueHandle(pointer);
    try { throw new GuestError(value.dup(), true); }
    finally { value.dispose(); }
  };
}

/** quickjs-emscripten-core 0.32 exposes only a synchronous job runner, and its
 * release FFI omits cwrap's async option even for the MaybeAsync entrypoint.
 * Use the pinned ABI when a Promise continuation calls our asyncified fs.
 * Each command owns one context; never enter it concurrently while suspended.
 */
export async function executePendingJob(context: QuickJSAsyncContext): Promise<void> {
  const { memory } = context as unknown as { memory: ReturnType<QuickJSAsyncContext['getMemory']> };
  const ffi = memory.ffi;
  if (!('QTS_ExecutePendingJob_MaybeAsync' in ffi)) throw new Error('Async QuickJS job runner unavailable');
  const execute = memory.module.cwrap('QTS_ExecutePendingJob', 'number', ['number', 'number', 'number'], { async: true }) as typeof ffi.QTS_ExecutePendingJob_MaybeAsync;
  const pointer = memory.newMutablePointerArray<Parameters<typeof execute>[2]>(1);
  try {
    const result = await execute(memory.rt.value, 1, pointer.value.ptr);
    const value = memory.heapValueHandle(result);
    try {
      if (context.typeof(value) !== 'number') throw new GuestError(value.dup());
    } finally { value.dispose(); }
  } finally { pointer.dispose(); }
}

/** Enter a retained guest callback through the same suspendable WASM boundary. */
export async function callGuestFunction(context: QuickJSAsyncContext, callback: QuickJSHandle, ...arguments_: QuickJSHandle[]): Promise<QuickJSHandle> {
  context.runtime.assertOwned(callback);
  for (const argument of arguments_) context.runtime.assertOwned(argument);
  const { memory } = context as unknown as { memory: ReturnType<QuickJSAsyncContext['getMemory']> };
  const ffi = memory.ffi;
  if (!('QTS_Call_MaybeAsync' in ffi)) throw new Error('Async QuickJS callback runner unavailable');
  const execute = memory.module.cwrap('QTS_Call', 'number', ['number', 'number', 'number', 'number', 'number'], { async: true }) as typeof ffi.QTS_Call_MaybeAsync;
  const args = memory.toPointerArray(arguments_);
  try {
    const result = await execute(memory.ctx.value, callback.value, context.undefined.value, arguments_.length, args.value);
    const error = ffi.QTS_ResolveException(memory.ctx.value, result);
    const value = memory.heapValueHandle(error || result);
    if (error) {
      ffi.QTS_FreeValuePointer(memory.ctx.value, result);
      throw new GuestError(value);
    }
    return value;
  } finally { args.dispose(); }
}
