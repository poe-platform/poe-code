import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

// On-demand real guest acceptance: Node from .nvmrc, --import tsx, and the
// unmodified pyodide@314.0.6 directory in SAFE_BASH_PYTHON_RUNTIME_ROOT.
const root = process.env.SAFE_BASH_PYTHON_RUNTIME_ROOT;
assert.ok(root, 'Set SAFE_BASH_PYTHON_RUNTIME_ROOT to pyodide@314.0.6');
registerHooks({ resolve(specifier, context, next) {
  return next(specifier === '@poe-code/safe-fs/core'
    ? new URL('../../src/core.ts', import.meta.url).href : specifier, context);
} });
const { loadPyodide } = await import(pathToFileURL(resolve(root, 'pyodide.mjs')));
const { default: createPyodideModule } = await import(pathToFileURL(resolve(root, 'pyodide.asm.mjs')));
const { createPythonJspiExecutor } = await import('../../../safe-bash-command-python/src/jspi.ts');
const { createPythonJspiTrampoline, createPythonJspiNativeCall, createPythonJspiStatResult } = await import('../../../safe-bash-command-python/src/jspi-trampoline.ts');
const { createMemoryFuseFileSystem, PythonFileSystem, PythonStatTranslator, readFuseFile } = await import('../../src/core.ts');
const modules = {
  trampoline: new WebAssembly.Module(createPythonJspiTrampoline()),
  nativeCall: new WebAssembly.Module(createPythonJspiNativeCall()),
  statResult: new WebAssembly.Module(createPythonJspiStatResult()),
};

async function run(fs, code, { signal = new AbortController().signal, output: observe = () => {} } = {}) {
  const service = new PythonFileSystem(fs, { cwd: '/', signal });
  const metadata = new PythonStatTranslator();
  const executor = createPythonJspiExecutor({ ...modules, async loadRuntime(configuration) {
    return loadPyodide({ indexURL: resolve(root) + '/',
      async createPyodideModule(settings) {
        const module = await createPyodideModule({ ...settings, instantiateWasm(imports, receive) {
          configuration.bindImports(imports);
          return settings.instantiateWasm(imports, (instance, wasm) => {
            configuration.bindInstance(instance);
            receive(instance, wasm);
          });
        } });
        configuration.bindScheduler(module.API);
        return module;
      }, jsglobals: configuration.jsglobals, args: configuration.args, env: configuration.env, enableRunUntilComplete: false });
  } });
  let output = '';
  try {
    const status = await executor.run({ invocation: { args: ['-c', code], cwd: '/', env: {} },
      runtimeMount: '/.runtime', maxTransferBytes: 65536, signal, onReady() {},
      async dispatch(request) {
        if (request.op === 'stdout' || request.op === 'stderr') {
          output += new TextDecoder().decode(Uint8Array.from(request.args[0]));
          await observe(output);
          return;
        }
        if (request.op === 'stdin') return [];
        const value = await service.dispatch(request);
        return ['stat', 'lstat', 'fstat', 'directoryLookup'].includes(request.op) ? metadata.translate(value) : value;
      },
    });
    return { status, output };
  } finally { await executor.terminate(); await service.close(); }
}

const connect = "import sqlite3\nc = sqlite3.connect('/fresh.sqlite', timeout=0)\n";

test('real JSPI SQLite commits, reopens, arbitrates writers and recovers an interrupted journal', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    assert.deepEqual(await run(fs, connect + `
c.execute('CREATE TABLE t(x INTEGER)')
c.execute('INSERT INTO t VALUES(2719)')
c.execute('CREATE TABLE payload(x TEXT)')
c.executemany('INSERT INTO payload VALUES(?)', [('a' * 2000,)] * 40)
c.commit()
d = sqlite3.connect('/fresh.sqlite', timeout=0)
c.execute('BEGIN IMMEDIATE')
try:
 d.execute('INSERT INTO t VALUES(99)')
 raise AssertionError('second writer was admitted')
except sqlite3.OperationalError as error:
 assert error.sqlite_errorcode == sqlite3.SQLITE_BUSY, error.sqlite_errorcode
c.rollback()
d.close()
c.close()
c = sqlite3.connect('/fresh.sqlite', timeout=0)
assert c.execute('SELECT * FROM t').fetchall() == [(2719,)]
c.close()
print('committed and reopened')
`), { status: 0, output: 'committed and reopened\n' });

    const committed = await readFuseFile(fs, '/fresh.sqlite');
    const ready = Promise.withResolvers(), release = Promise.withResolvers();
    const controller = new AbortController();
    const writer = run(fs, connect + `
c.execute('PRAGMA cache_size=1')
c.execute('BEGIN IMMEDIATE')
c.execute("UPDATE payload SET x = replace(x, 'a', 'b')")
c.execute('INSERT INTO t VALUES(99)')
print('locked', flush=True)
c.commit()
`, { signal: controller.signal, async output(value) {
      if (value === 'locked\n') { ready.resolve(); await release.promise; }
    } });
    // Observe failures immediately, including failure before reaching the gate.
    const stopped = writer.then(value => { ready.reject(new Error(JSON.stringify(value))); return value; }, error => { ready.reject(error); return error; });
    try {
      await ready.promise;
      assert.deepEqual(await run(fs, connect + `
try:
 c.execute('BEGIN IMMEDIATE')
 raise AssertionError('competing executor was admitted')
except sqlite3.OperationalError as error:
 assert error.sqlite_errorcode == sqlite3.SQLITE_BUSY, error.sqlite_errorcode
c.close()
print('busy')
`), { status: 0, output: 'busy\n' });
      // Dirty pages have reached the canonical database while the rollback
      // journal still owns recovery of the previously committed image.
      const journal = await readFuseFile(fs, '/fresh.sqlite-journal');
      assert.ok(journal.length > 512);
      assert.notDeepEqual(await readFuseFile(fs, '/fresh.sqlite'), committed, 'dirty pages must reach the database before interruption');
      controller.abort(new Error('interrupted writer'));
    } finally { controller.abort(); release.resolve(); await stopped; }
    assert.ok((await stopped) instanceof Error, 'interrupted executor must reject');
    assert.deepEqual(Array.from((await readFuseFile(fs, '/fresh.sqlite-journal')).subarray(0, 8)), [0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7], 'a hot rollback journal survives interruption');
    assert.deepEqual(await run(fs, connect + `
assert c.execute('SELECT * FROM t').fetchall() == [(2719,)]
assert c.execute("SELECT count(*) FROM payload WHERE x = ?", ('a' * 2000,)).fetchone() == (40,)
assert c.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
c.execute('INSERT INTO t VALUES(2720)')
c.commit()
c.close()
print('recovered and committed')
`), { status: 0, output: 'recovered and committed\n' });
  } finally { await fs.destroy(); }
});

test('real JSPI SQLite reports an explicit lock error without provider support', async () => {
  const fs = createMemoryFuseFileSystem();
  delete fs.getlk;
  delete fs.setlk;
  delete fs.releaseLocks;
  try {
    assert.deepEqual(await run(fs, connect + `
try:
 c.execute('CREATE TABLE t(x INTEGER)')
 raise AssertionError('unsupported provider accepted locks')
except sqlite3.OperationalError as error:
 assert error.sqlite_errorcode == sqlite3.SQLITE_IOERR_LOCK, error.sqlite_errorcode
c.close()
print('unsupported')
`), { status: 0, output: 'unsupported\n' });
  } finally { await fs.destroy(); }
});
