import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
import {createPythonExecutorCommands,createPythonJspiExecutor,createPythonJspiTrampoline,createPythonJspiNativeCall,createPythonJspiStatResult} from './executor.js';
import {preparePythonJspiSource} from './jspi-source.js';

// The two C fixtures below packaged as a wheel exercise bootstrap loadPackage too.
const fixture = Buffer.from('UEsDBBQAAAAAAAAAIQBqFeubLQEAAC0BAAAPAAAAZml4dHVyZS9tYWluLnNvAGFzbQEAAAAAMAhkeWxpbmsuMAEECgAAAAIPAQ1saWJmaXh0dXJlLnNvBQ4BDCRPUklHSU4vZGVwcwEUBGADf39/AX9gAAF/YAAAYAF/AX8CVwYDZW52BG9wZW4AAANlbnYEcmVhZAAAA2VudgVjbG9zZQADA2VudgpkZXBlbmRlbmN5AAEDZW52DV9fbWVtb3J5X2Jhc2UDfwADZW52Bm1lbW9yeQIAAQMEAwICAQceAhFfX3dhc21fY2FsbF9jdG9ycwAEBmFuc3dlcgAGCAEFDAEBCkUDHwECfyMAIgBBAEEAEAAiASAAQQlqQQEQARogARACGgsJACMAQQA6AAkLGQEBf0F/IQAjAC0ACUH2AEYEfxADBSAACwsLDwEAIwALCS9mZmkudHh0AFBLAwQUAAAAAAAAACEA/XhE4FcAAABXAAAAGgAAAGZpeHR1cmUvZGVwcy9saWJmaXh0dXJlLnNvAGFzbQEAAAAADwhkeWxpbmsuMAEEAAAAAAEIAmAAAGAAAX8DAwIAAQciAhFfX3dhc21fY2FsbF9jdG9ycwAACmRlcGVuZGVuY3kAAQoJAgIACwQAQSoLUEsDBBQAAAAAAAAAIQBLSx6QMQAAADEAAAAeAAAAZml4dHVyZS0xLjAuZGlzdC1pbmZvL01FVEFEQVRBTWV0YWRhdGEtVmVyc2lvbjogMi4xCk5hbWU6IGZpeHR1cmUKVmVyc2lvbjogMS4wClBLAwQUAAAAAAAAACEA9Du/jVYAAABWAAAAGwAAAGZpeHR1cmUtMS4wLmRpc3QtaW5mby9XSEVFTFdoZWVsLVZlcnNpb246IDEuMApSb290LUlzLVB1cmVsaWI6IGZhbHNlClRhZzogY3AzMTQtY3AzMTQtcHllbXNjcmlwdGVuXzIwMjZfMF93YXNtMzIKUEsBAhQDFAAAAAAAAAAhAGoV65stAQAALQEAAA8AAAAAAAAAAAAAAIABAAAAAGZpeHR1cmUvbWFpbi5zb1BLAQIUAxQAAAAAAAAAIQD9eETgVwAAAFcAAAAaAAAAAAAAAAAAAACAAVoBAABmaXh0dXJlL2RlcHMvbGliZml4dHVyZS5zb1BLAQIUAxQAAAAAAAAAIQBLSx6QMQAAADEAAAAeAAAAAAAAAAAAAACAAekBAABmaXh0dXJlLTEuMC5kaXN0LWluZm8vTUVUQURBVEFQSwECFAMUAAAAAAAAACEA9Du/jVYAAABWAAAAGwAAAAAAAAAAAAAAgAFWAgAAZml4dHVyZS0xLjAuZGlzdC1pbmZvL1dIRUVMUEsFBgAAAAAEAAQAGgEAAOUCAAAAAA==', 'base64');
const fixtureFile = 'fixture-1.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl';
const root = new URL('.', import.meta.resolve('pyodide'));
const glueURL = new URL('pyodide.asm.mjs', root);
const source = await readFile(glueURL, 'utf8');

test('JSPI glue preparation rejects altered or already prepared sources', () => {
  assert.throws(() => preparePythonJspiSource(source+'\n'), /314.0.6/);
  assert.throws(() => preparePythonJspiSource(preparePythonJspiSource(source)), /314.0.6/);
});

test('native I/O, failed library probes and concurrent loads preserve Python task state', async () => {
  const engine = (globalThis as any).WebAssembly;
  const {loadPyodide} = await import(new URL('pyodide.mjs', root).href);
  // Resolve the glue's own Node imports against its installed package without writing a fixture file.
  const prepared = preparePythonJspiSource(source).replaceAll('import.meta.url', JSON.stringify(glueURL.href));
  const {default:createPyodideModule} = await import('data:text/javascript;base64,'+Buffer.from(prepared).toString('base64'));
  const [trampoline,nativeCall,statResult] = await Promise.all([
    createPythonJspiTrampoline(),createPythonJspiNativeCall(),createPythonJspiStatResult(),
  ].map(bytes => engine.compile(bytes)));
  const fs = createMemoryFuseFileSystem();
  const executors: ReturnType<typeof createPythonJspiExecutor>[] = [];
  const command = createPythonExecutorCommands({libraries:[{fixture:async()=>({file:fixtureFile,bytes:fixture})}],createExecutor:() => {
    const executor = createPythonJspiExecutor({trampoline,nativeCall,statResult,async loadRuntime(configuration) {
      const runtime = await loadPyodide({indexURL:fileURLToPath(root),jsglobals:configuration.jsglobals,args:configuration.args,
        env:configuration.env,stdin:() => null,stdout:() => {},stderr:() => {},enableRunUntilComplete:false,
        async createPyodideModule(settings: any) {
          const instantiate = settings.instantiateWasm;
          const module = await createPyodideModule({...settings,instantiateWasm(imports: any,receive: any) {
            configuration.bindImports(imports);
            return instantiate(imports,(instance: any,compiled: any) => {
              configuration.bindInstance(instance);receive(instance,compiled);
            });
          }});
          configuration.bindScheduler(module.API);
          return module;
        },
      });
      // Emscripten 5.0.3 SIDE_MODULE=2 fixtures: answer() calls dependency(),
      // and its C constructor opens/reads/closes /ffi.txt. RPATH is $ORIGIN/deps.
      runtime.FS.mkdir('/lib/dynlib-test');
      runtime.FS.mkdir('/lib/dynlib-test/deps');
      runtime.FS.writeFile('/lib/dynlib-test/corrupt.so', new Uint8Array([1,2,3]));
      runtime.FS.writeFile('/lib/dynlib-test/main.so', Buffer.from('AGFzbQEAAAAAMAhkeWxpbmsuMAEECgAAAAIPAQ1saWJmaXh0dXJlLnNvBQ4BDCRPUklHSU4vZGVwcwEUBGADf39/AX9gAAF/YAAAYAF/AX8CVwYDZW52BG9wZW4AAANlbnYEcmVhZAAAA2VudgVjbG9zZQADA2VudgpkZXBlbmRlbmN5AAEDZW52DV9fbWVtb3J5X2Jhc2UDfwADZW52Bm1lbW9yeQIAAQMEAwICAQceAhFfX3dhc21fY2FsbF9jdG9ycwAEBmFuc3dlcgAGCAEFDAEBCkUDHwECfyMAIgBBAEEAEAAiASAAQQlqQQEQARogARACGgsJACMAQQA6AAkLGQEBf0F/IQAjAC0ACUH2AEYEfxADBSAACwsLDwEAIwALCS9mZmkudHh0AA==','base64'));
      runtime.FS.writeFile('/lib/dynlib-test/deps/libfixture.so', Buffer.from('AGFzbQEAAAAADwhkeWxpbmsuMAEEAAAAAAEIAmAAAGAAAX8DAwIAAQciAhFfX3dhc21fY2FsbF9jdG9ycwAACmRlcGVuZGVuY3kAAQoJAgIACwQAQSoL','base64'));
      runtime.runPython(`
import ctypes
try:
    ctypes.CDLL('/lib/dynlib-test/main.so')
except OSError as error:
    assert 'requires an active JSPI executor' in str(error)
else:
    raise AssertionError('Synchronous bootstrap dlopen was accepted')
`);
      runtime.FS.writeFile('/lib/dynlib-test/leaf.so', runtime.FS.readFile('/lib/dynlib-test/deps/libfixture.so'));
      // Minimal side modules with circular NEEDED entries; each exports a function returning 42.
      runtime.FS.writeFile('/lib/dynlib-test/cyc_a.so', Buffer.from('AGFzbQEAAAAAPQhkeWxpbmsuMAEEAAAAAAIsASovLnB5b2RpZGUtcnVudGltZS9saWIvZHlubGliLXRlc3QvY3ljX2Iuc28BBQFgAAF/AwIBAAcJAQVjeWNfYQAACgYBBABBKgs=', 'base64'));
      runtime.FS.writeFile('/lib/dynlib-test/cyc_b.so', Buffer.from('AGFzbQEAAAAAPQhkeWxpbmsuMAEEAAAAAAIsASovLnB5b2RpZGUtcnVudGltZS9saWIvZHlubGliLXRlc3QvY3ljX2Euc28BBQFgAAF/AwIBAAcJAQVjeWNfYgAACgYBBABBKgs=', 'base64'));
      runtime.FS.writeFile('/ffi.txt', new TextEncoder().encode('virtual native IO'));
      runtime._api.lockfile_packages.fixture = {depends:[],file_name:fixtureFile,imports:['fixture'],install_dir:'site',name:'fixture',package_type:'package',sha256:'5dcb743034cf09c9cbfd7b687159d5f35d5fdd91f1dab208ced172812a0c328c',unvendored_tests:false,version:'1.0'};
      return runtime;
    }});
    executors.push(executor);
    return executor;
  }})[0]!;
  let stdout = '', stderr = '';
  try {
    const result = await command.execute({command:'python',args:['-c',`
import ctypes
from pathlib import Path
path = Path('/ffi.txt')
path.write_text('virtual native IO')
libc = ctypes.CDLL(None)
libc.open.argtypes = [ctypes.c_char_p, ctypes.c_int]
libc.open.restype = ctypes.c_int
assert libc.open(b'/missing', 0) == -1
fd = libc.open(b'/ffi.txt', 0)
assert fd >= 0
assert libc.close(fd) == 0
callback_type = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int))
calls = []
@callback_type
def compare(left, right):
    assert path.read_text() == 'virtual native IO'
    calls.append((left[0], right[0]))
    return left[0] - right[0]
values = (ctypes.c_int * 4)(4, 1, 3, 2)
libc.qsort.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_size_t, callback_type]
libc.qsort.restype = None
libc.qsort(values, len(values), ctypes.sizeof(ctypes.c_int), compare)
assert list(values) == [1, 2, 3, 4]
assert len(calls) > 1
assert path.read_text() == 'virtual native IO'
import os, sys
assert ctypes.CDLL(sys.prefix + '/lib/python3.14/site-packages/fixture/main.so').answer() == 42
os.environ['LD_LIBRARY_PATH'] = '/missing-guest-libraries'
for filename in ('/nonexistent/missing.so', sys.prefix + '/lib/dynlib-test/corrupt.so'):
    for attempt in range(2):
        try:
            ctypes.CDLL(filename)
        except OSError as error:
            assert 'could not load dynamic lib' in str(error)
        else:
            raise AssertionError('Invalid native library was accepted')
import asyncio
async def loader():
    library = ctypes.CDLL(sys.prefix + '/lib/dynlib-test/main.so')
    assert library.answer() == 42
    return 'loaded'
async def reader():
    for _ in range(5):
        assert path.read_text() == 'virtual native IO'
        await asyncio.sleep(0)
    return 'read'
async def concurrent():
    assert await asyncio.gather(loader(), reader(), loader()) == ['loaded', 'read', 'loaded']
asyncio.run(concurrent())
async def leaf():
    assert ctypes.CDLL(sys.prefix + '/lib/dynlib-test/leaf.so').dependency() == 42
async def concurrent_leaf():
    await asyncio.gather(leaf(), reader(), leaf())
asyncio.run(concurrent_leaf())
assert ctypes.CDLL(sys.prefix + '/lib/dynlib-test/main.so').answer() == 42
assert ctypes.CDLL(sys.prefix + '/lib/dynlib-test/cyc_a.so').cyc_a() == 42
assert ctypes.CDLL(sys.prefix + '/lib/dynlib-test/cyc_b.so').cyc_b() == 42
print('native calls and callbacks passed')
`],cwd:'/',env:{},fs,executionScope:{},signal:AbortSignal.timeout(10000),
      stdin:{async *[Symbol.asyncIterator]() {}},stdout:{async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr:{async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.equal(stdout, 'native calls and callbacks passed\n');
  } finally {
    await Promise.all(executors.map(executor => executor.terminate()));
    await fs.destroy();
  }
});
