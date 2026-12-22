import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPythonJspiExecutor,
  createPythonJspiTrampoline, createPythonJspiNativeCall, createPythonJspiStatResult } from "./index.js";

const WebAssembly = (globalThis as any).WebAssembly;

const start = () => ({ signal: new AbortController().signal,
  invocation: {args:['-c','pass'],cwd:'/',env:{}},runtimeMount:'/.runtime',maxTransferBytes:64,
  dispatch:async () => undefined, onReady() {} });

test('JSPI rejects an incompatible compiled bridge before replacing runtime imports', async context => {
  for (const [name, value] of Object.entries({Suspending:function(fn:unknown){return fn;},promising:(fn:unknown)=>fn})) {
    const previous=Object.getOwnPropertyDescriptor(WebAssembly,name);
    Object.defineProperty(WebAssembly,name,{configurable:true,writable:true,value});
    context.after(()=>{if(previous)Object.defineProperty(WebAssembly,name,previous);else Reflect.deleteProperty(WebAssembly,name);});
  }
  const empty=new WebAssembly.Module(Uint8Array.of(0,97,115,109,1,0,0,0));
  const imports={fd_read:()=>0,fd_write:()=>0,__syscall_openat:()=>3};
  const originals={...imports};
  const executor=createPythonJspiExecutor({trampoline:empty,nativeCall:empty,statResult:empty,
    async loadRuntime(configuration){
      configuration.bindImports({env:imports});
      throw new Error('incompatible bridge was accepted');
    }});
  await assert.rejects(executor.run(start()),{category:'runtime-abi'});
  assert.deepEqual(imports,originals);
  await executor.terminate();
});

test('JSPI schedules native syscalls behind suspended import metadata',async context=>{
  let calls:Record<string,(...args:number[])=>Promise<number>>;
  let send:(pointer:number)=>Promise<number>;
  for (const [name,value] of Object.entries({
    Suspending:function(fn:unknown){return fn;},promising:(fn:unknown)=>fn,
    Instance:function(this:{exports:unknown},_module:unknown,imports:any){
      if(imports.request?.__syscall_getcwd)calls=imports.request;
      if(imports.request?.send)send=imports.request.send;
      this.exports=imports.original??{};
    },Table:function(){return {set(){}};},
  })) {
    const previous=Object.getOwnPropertyDescriptor(WebAssembly,name);
    Object.defineProperty(WebAssembly,name,{configurable:true,writable:true,value});
    context.after(()=>{if(previous)Object.defineProperty(WebAssembly,name,previous);else Reflect.deleteProperty(WebAssembly,name);});
  }
  let entered!:()=>void,release!:()=>void;
  const started=new Promise<void>(resolve=>{entered=resolve;});
  const held=new Promise<void>(resolve=>{release=resolve;});
  const memory=new Uint8Array(4096);
  let payload='["stat","/input",true]';
  const executor=createPythonJspiExecutor({trampoline:{},nativeCall:{},statResult:{},async loadRuntime(configuration){
    configuration.bindImports({env:{fd_read:()=>0,fd_write:()=>0,__syscall_openat:()=>3,__syscall_getcwd:()=>2}});
    configuration.bindInstance({exports:{syscall_syncify:()=>0}});
    configuration.bindScheduler({scheduleCallback(){}});
    return {version:'314.0.6',_api:{config:{}},globals:new Map(),
      FS:{root:{},filesystems:{MEMFS:{}},mount(){},mkdir(){},cwd:()=> '/'},
      _module:{_PyThreadState_GetUnchecked:()=>1,jspiSupported:true,HEAPU8:memory,HEAPU32:new Uint32Array(memory.buffer),FS:{},
        _malloc:()=>16,_free(){},addFunction:()=>1,removeFunction(){},
        _PyImport_AddModule:()=>1,_PyCFunction_NewEx:()=>1,_PyModule_AddObject:()=>0,
        _PyObject_GetAttrString:()=>1,_Py_DecRef(){},_Py_FinalizeEx:()=>0,
        UTF8ToString:()=>payload},
      runPython:(source:string)=>source.includes('errno')?'{}':0,
      async runPythonAsync(source:string){
        if(source.includes('_safe_execution_code')){
          const metadata=send(0);
          await started;
          const cwd=calls.__syscall_getcwd!(2048,64);
          release();
          await metadata;
          assert.equal(await cwd,2);
          assert.deepEqual(memory.slice(2048,2050),new Uint8Array([47,0]));
          payload='["cursor","directoryLookup",7,"entry ü"]';
          const reply=await send(0);
          assert.deepEqual(JSON.parse(new TextDecoder().decode(memory.subarray(reply,memory.indexOf(0,reply)))),{value:{ino:42}});
        }
        return 0;
      },
    };
  }});
  assert.equal(await executor.run({...start(),dispatch:async request=>{
    if(request.op==='directoryLookup'){
      assert.deepEqual(request.args,[7,'entry ü']);
      return {ino:42};
    }
    assert.equal(request.op,'stat');entered();await held;
    return {type:'file',mode:0o644,size:0};
  }}),0);
  await executor.terminate();
});

test('JSPI relocation preserves preloaded native library identity',async context=>{
  for (const [name,value] of Object.entries({
    Suspending:function(fn:unknown){return fn;},promising:(fn:unknown)=>fn,
    Instance:function(this:{exports:unknown},_module:unknown,imports:{original?:unknown}){this.exports=imports.original??{};},
    Table:function(){return {set(){}};},
  })) {
    const previous=Object.getOwnPropertyDescriptor(WebAssembly,name);
    Object.defineProperty(WebAssembly,name,{configurable:true,writable:true,value});
    context.after(()=>{if(previous)Object.defineProperty(WebAssembly,name,previous);else Reflect.deleteProperty(WebAssembly,name);});
  }
  const library={},external={},libraries:Record<string,object>={'/lib/python3.14/site-packages/library.so':library,'/caller/library.so':external};
  const stop=new Error('relocation inspected');let observed:unknown;
  const executor=createPythonJspiExecutor({trampoline:{},nativeCall:{},statResult:{},async loadRuntime(configuration){
    configuration.bindImports({env:{fd_read:()=>0,fd_write:()=>0,__syscall_openat:()=>3}});
    configuration.bindInstance({exports:{syscall_syncify:()=>0}});
    configuration.bindScheduler({scheduleCallback(){}});
    return {version:'314.0.6',_api:{config:{}},_module:{_PyThreadState_GetUnchecked:()=>1,jspiSupported:true,LDSO:{loadedLibsByName:libraries},_Py_FinalizeEx:()=>0},
      globals:{set(){},delete(){}},FS:{root:{},filesystems:{MEMFS:{}},mount(){},mkdir(){}},
      runPython(source:string){if(source.includes('_rebase_runtime_path')){observed=libraries['/.runtime/lib/python3.14/site-packages/library.so'];throw stop;}},
      async runPythonAsync(){},
    };
  }});
  await assert.rejects(executor.run(start()),error=>error===stop);
  assert.equal(observed,library);
  assert.equal(libraries['/lib/python3.14/site-packages/library.so'],library);
  assert.equal(libraries['/.runtime/caller/library.so'],undefined);
  assert.equal(libraries['/caller/library.so'],external);
  await executor.terminate();
});

test('JSPI executor retires before admission without acquiring or disposing a borrowed loader', async () => {
  let acquisitions = 0;
  const executor = createPythonJspiExecutor({trampoline:new WebAssembly.Module(createPythonJspiTrampoline()),
    nativeCall:new WebAssembly.Module(createPythonJspiNativeCall()),
    statResult:new WebAssembly.Module(createPythonJspiStatResult()),
    async loadRuntime() { acquisitions++; throw new Error('should not load'); }});
  await executor.terminate();
  await assert.rejects(executor.run(start()));
  assert.equal(acquisitions,0);
});

test('JSPI executor requires the host to install imports before interpreter startup', async () => {
  const executor = createPythonJspiExecutor({trampoline:new WebAssembly.Module(createPythonJspiTrampoline()),
    nativeCall:new WebAssembly.Module(createPythonJspiNativeCall()),
    statResult:new WebAssembly.Module(createPythonJspiStatResult()),
    async loadRuntime() { return {version:'314.0.6'} as any; }});
  await assert.rejects(executor.run(start()), {category:'runtime-abi'});
  await executor.terminate();
});

test('an empty prepared package session does not require dynamic package loading', async () => {
  const failure = new Error('loader reached');
  const executor = createPythonJspiExecutor({trampoline:new WebAssembly.Module(createPythonJspiTrampoline()),
    nativeCall:new WebAssembly.Module(createPythonJspiNativeCall()), statResult:new WebAssembly.Module(createPythonJspiStatResult()),
    async loadRuntime() { throw failure; }});
  await assert.rejects(executor.run({...start(), packages:{session:'prepared',requirements:[],offline:true}}), error => error === failure);
  await executor.terminate();
});

test('distinguishes drained native descriptor close failures from incomplete termination in a capacity-1 executor pool (#1110)', async () => {
  const { createPythonExecutorPool } = await import("./executor-pool.js");
  const conflict = Object.assign(new Error('EAGAIN: conditional publication conflict'), { code: 'EAGAIN' });
  const origSuspending = WebAssembly.Suspending;
  const origPromising = WebAssembly.promising;
  const origInstance = WebAssembly.Instance;
  const origTable = WebAssembly.Table;
  WebAssembly.Suspending = function Suspending(fn: any) { return fn; };
  WebAssembly.promising = (fn: any) => fn;
  let currentInvoke: ((name: string, args: number[]) => Promise<number>) | undefined;
  WebAssembly.Instance = function Instance(_mod: any, imports: any) {
    if (imports?.request?.__syscall_openat) {
      currentInvoke = (_name: string, args: number[]) => imports.request.__syscall_openat(...args);
    }
    this.exports = imports?.original ?? {};
  };
  WebAssembly.Table = function Table() {
    return { set() {} };
  };

  try {
    let runCount = 0;
    let releaseHang: (() => void) | undefined;

    const ignoredMakeExecutor = (onOpenAndClose: (native: any) => Promise<void>) => createPythonJspiExecutor({
      trampoline: {},
      nativeCall: {},
      statResult: {},
      async loadRuntime(cfg) {
        cfg.bindImports({
          env: {
            fd_read: () => 0,
            fd_write: () => 0,
            __syscall_openat: () => 3,
          },
        });
        cfg.bindInstance({ exports: { syscall_syncify: () => 0 } });
        cfg.bindScheduler({ scheduleCallback: () => {} });
        const memory = new Uint8Array(65536);
        const streams: any[] = [];
        return {
          version: '314.0.6',
          _module: {_PyThreadState_GetUnchecked:()=>1,
            jspiSupported: true,
            HEAPU8: memory,
            FS: {
              streams,
              createStream(stream: any) {
                const fd = Math.max(3, streams.length);
                streams[fd] = { ...stream, fd };
                return streams[fd];
              },
              closeStream(fd: number) { streams[fd] = null; },
            },
            _Py_FinalizeEx: () => 0,
            _free: () => {},
            removeFunction: () => {},
            addFunction: () => 1,
            getValue: () => 0,
            setValue: () => {},
            UTF8ToString: () => '["stat","/",false]',
            lengthBytesUTF8: () => 2,
            stringToUTF8: () => {},
            _malloc: () => 16,
          },
          globals: new Map(),
          FS: {
            root: {},
            filesystems: { MEMFS: {} },
            mount: () => {},
            mkdir: () => {},
            currentPath: '/',
            cwd: () => '/',
            readdir: () => ['.', '..'],
          },
          runPython: (code: string) => code.includes('errno') ? '{"EIO":5,"EINTR":4,"EINVAL":22}' : 0,
          runPythonAsync: async (code: string) => {
            if (code.includes('_safe_execution_code')) {
              await onOpenAndClose(memory);
            }
            return 0;
          },
        };
      },
    });


    const pool = createPythonExecutorPool({
      maxConcurrentExecutors: 1,
      createExecutor: () => {
        const idx = ++runCount;
        return createPythonJspiExecutor({
          trampoline: {},
          nativeCall: {},
          statResult: {},
          async loadRuntime(cfg) {
            cfg.bindImports({
              env: {
                fd_read: () => 0,
                fd_write: () => 0,
                __syscall_openat: (..._args: number[]) => {
                  // Trigger native __syscall_openat via request bound by bindImports
                  return 3;
                },
              },
            });
            cfg.bindInstance({ exports: { syscall_syncify: () => 0 } });
            const scheduler = { scheduleCallback: (_callback: () => unknown) => {} };
            cfg.bindScheduler(scheduler);
            const memory = new Uint8Array(65536);
            memory.set(new TextEncoder().encode('/dirty\0'), 256);
            const streams: any[] = [];
            const mod = {
              _PyThreadState_GetUnchecked: () => 1,
              jspiSupported: true,
              HEAPU8: memory,
              HEAPU32: new Uint32Array(memory.buffer),
              _PyImport_AddModule: () => 1,
              _PyCFunction_NewEx: () => 1,
              _PyModule_AddObject: () => 0,
              _PyObject_GetAttrString: () => 1,
              _Py_DecRef: () => {},
              FS: {
                streams,
                createStream(stream: any) {
                  const fd = Math.max(3, streams.length);
                  streams[fd] = { ...stream, fd };
                  return streams[fd];
                },
                closeStream(fd: number) { streams[fd] = null; },
              },
              _Py_FinalizeEx: () => { if (idx === 6) throw new Error('finalization did not complete'); return 0; },
              _free: () => {},
              removeFunction: () => {},
              addFunction: () => 1,
              getValue: () => 0,
              setValue: () => {},
              UTF8ToString: () => '["stat","/",false]',
              lengthBytesUTF8: () => 2,
              stringToUTF8: () => {},
              _malloc: () => 16,
            };
            return {
              version: '314.0.6',
              _api: { config: {} },
              _module: mod,
              globals: new Map(),
              FS: {
                root: {},
                filesystems: { MEMFS: {} },
                mount: () => {},
                mkdir: () => {},
                currentPath: '/',
                cwd: () => '/',
                readdir: () => ['.', '..'],
              },
              runPython: (code: string) => code.includes('errno') ? '{"EIO":5,"EINTR":4,"EINVAL":22}' : 0,
              runPythonAsync: async (code: string) => {
                if (code.includes('_safe_execution_code') && idx === 4) {
                  await new Promise<void>(resolve => scheduler.scheduleCallback(() => {
                    resolve();
                    throw new Error('execution context is no longer running');
                  }));
                }
                if (code.includes('_safe_execution_code') && idx !== 2 && idx < 4) {
                  await currentInvoke?.('__syscall_openat', [-100, 256, 1, 0]);
                }
                return 0;
              },
            };
          },
        });
      },
    });



    // 1. First run: open a native descriptor whose close rejects with EAGAIN during JSPI teardown.
    const first = pool.createExecutor();
    await assert.rejects(
      first.run({
        ...start(),
        dispatch: async (req: any) => {
          if (req.op === 'open') return 1;
        if (req.op === 'fileInfo') return { seekable: true, positionedRead: true, positionedWrite: true, truncate: true, synchronization: 'storage' };
          if (req.op === 'close') throw conflict;
          return undefined;
        },
      }),
      (err: any) => err instanceof AggregateError && err.errors[0] === conflict
    );
    await first.terminate();
    assert.equal(pool.inspect().active, 0);

    // 2. Second run in the same capacity-1 pool succeeds!
    const second = pool.createExecutor();
    assert.equal(await second.run(start()), 0);
    await second.terminate();
    assert.equal(pool.inspect().active, 0);

    // 3. Third run: hanging native close continues to hold pool admission until close drains.
    const hangPromise = new Promise<void>(resolve => { releaseHang = resolve; });
    const third = pool.createExecutor();
    let thirdSettled = false;
    const thirdRun = third.run({
      ...start(),
      dispatch: async (req: any) => {
        if (req.op === 'open') return 1;
        if (req.op === 'fileInfo') return { seekable: true, positionedRead: true, positionedWrite: true, truncate: true, synchronization: 'storage' };
        if (req.op === 'close') {
          await hangPromise;
          throw conflict;
        }
        return undefined;
      },
    }).finally(() => { thirdSettled = true; });

    await new Promise(resolve => setTimeout(resolve, 20));
    const thirdTerminate = third.terminate();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(thirdSettled, false);
    assert.equal(pool.inspect().active, 1);
    assert.throws(() => pool.createExecutor(), { category: 'capacity' });

    releaseHang!();
    await assert.rejects(thirdRun, (err: any) => err instanceof AggregateError && err.errors[0] === conflict);
    await thirdTerminate;
    assert.equal(pool.inspect().active, 0);

    // Callback failure is reported by run, but successful finalization recovers capacity.
    const fourth = pool.createExecutor();
    await assert.rejects(fourth.run(start()), /execution context is no longer running/);
    await fourth.terminate();
    assert.equal(pool.inspect().active, 0);
    const fifth = pool.createExecutor();
    await fifth.run(start());
    await fifth.terminate();
    const sixth = pool.createExecutor();
    await assert.rejects(sixth.run(start()), /finalization did not complete/);
    await assert.rejects(async () => { await sixth.terminate(); }, /finalization did not complete/);
    assert.equal(pool.inspect().active, 1);
    assert.throws(() => pool.createExecutor(), {category:'capacity'});
  } finally {
    WebAssembly.Suspending = origSuspending;
    WebAssembly.promising = origPromising;
    WebAssembly.Instance = origInstance;
    WebAssembly.Table = origTable;
  }
});

test('JSPI admits explicitly prepared package requests to the configured runtime',async()=>{
 const failure=new Error('configured loader reached');
 const executor=createPythonJspiExecutor({trampoline:new WebAssembly.Module(createPythonJspiTrampoline()),
  nativeCall:new WebAssembly.Module(createPythonJspiNativeCall()),statResult:new WebAssembly.Module(createPythonJspiStatResult()),
  async loadRuntime(){throw failure;}});
 await assert.rejects(executor.run({...start(),packages:{session:'prepared',requirements:['fixture==1'],offline:true},installOnly:true}),error=>error===failure);
 await executor.terminate();
});
