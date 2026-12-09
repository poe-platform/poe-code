import type { QuickJSAsyncContext } from 'quickjs-emscripten';

/** quickjs-emscripten 0.31 exposes only a synchronous job runner, and its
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
      if (context.typeof(value) !== 'number') throw context.dump(value);
    } finally { value.dispose(); }
  } finally { pointer.dispose(); }
}
