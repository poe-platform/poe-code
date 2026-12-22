/** Keep the pinned loader's synchronous handle API while its native I/O suspends. */
export function installPythonJspiDynlib(module: any): void {
 const engine = (globalThis as any).WebAssembly;
 const load = module._emscripten_dlopen_promise;
 // Detached native searches and constructors have no Python task state.
 // Give each its own C stack; the syscall bridge parks it while I/O waits.
 module.safeBashNativeCall = (fn: any, ...args: any[]) => {
  module.enterTask();
  module.stackStop = module._emscripten_stack_get_current();
  return engine.promising(fn)(...args);
 };
 module._emscripten_dlopen_promise = (pointer:number,flags:number):number => {
  // The native JS loader restores its stack immediately after receiving a handle.
  const bytes = new TextEncoder().encode(module.UTF8ToString(pointer)+'\0');
  const owned = module._malloc(bytes.length);
  if(!owned)throw new Error('Native library pathname allocation failed');
  module.HEAPU8.set(bytes,owned);
  const promise = Promise.resolve().then(async()=>{
   try {
    const id = await module.safeBashNativeCall(load,owned,flags);
    const completion = module.getPromise(id);
    module.promiseMap.free(id);
    return await completion;
   } finally {module._free(owned);}
  });
  return module.promiseMap.allocate({promise});
 };
}
