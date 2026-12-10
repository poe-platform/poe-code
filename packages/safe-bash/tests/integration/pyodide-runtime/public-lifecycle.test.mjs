import { createMemoryFuseFileSystem, createMountFuseFileSystem, createQuotaFuseFileSystem, createReadOnlyFuseFileSystem, iterateFuseDirectory, mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from '@poe-platform/safe-fs/core';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Shell, agentCommands, pythonCommands } from "@poe-platform/safe-bash";
import { createNodePythonWorker } from "@poe-platform/safe-bash/commands/python/node";
import { createWorker, runtimeModuleURL, delayedFileSystem, createOfflineCache } from './public-runtime-fixture.mjs';

const quote = value => "'" + value.split("'").join("'\\''") + "'";
const encode = value => new TextEncoder().encode(value);

test('built public Python finalization preserves atexit ordering, binary files and buffered shutdown output', { timeout: 30000 }, async t => {
  const tracked = delayedFileSystem(createMemoryFuseFileSystem(), 1);
  const shell = new Shell({ fs: tracked.fs }).use(pythonCommands({ createWorker }));
  t.after(() => shell.dispose());
  for (const status of [0, 7]) {
    const result = await shell.exec('python -c ' + quote(`
import atexit, sys
held = open('/shutdown', 'wb')
def first():
 held.write(bytes(range(256)))
 held.close()
 print('first')
def second():
 print('second')
atexit.register(first)
atexit.register(second)
print('body')
sys.exit(${status})
`));
    assert.equal(result.exitCode, status, result.stderr);
    assert.equal(result.stdout, 'body\nsecond\nfirst\n');
    assert.equal(result.stderr, '');
    assert.deepEqual(await readFuseFile(tracked.fs, '/shutdown'), Uint8Array.from({ length: 256 }, (_, index) => index));
    assert.equal(tracked.handles.size, 0);
    assert.equal(tracked.directoryHandles.size, 0);
  }
});

for (const mode of ['CPU loop', 'stdin']) {
  test(`built public Python cancellation interrupts atexit ${mode} and permits recovery`, { timeout: 15000 }, async t => {
    const tracked = delayedFileSystem(createMemoryFuseFileSystem(), 1);
    const shell = new Shell({ fs: tracked.fs }).use(pythonCommands({ createWorker, maxConcurrentWorkers: 1 }));
    t.after(() => shell.dispose());
    const controller = new AbortController();
    const reason = new Error('cancel atexit ' + mode);
    let reached;
    const shutdown = new Promise(resolve => { reached = resolve; });
    const writes = [];
    const source = {
      [Symbol.asyncIterator]() { return {
        next() { reached(); return new Promise(() => {}); },
        async return() { return { done: true }; },
      }; },
    };
    const running = shell.exec('python -c ' + quote(`
import atexit, os
held = open('/held', 'wb', buffering=0)
def shutdown():
 held.write(b'before abort')
 os.write(1, b'shutdown')
 ${mode === 'CPU loop' ? 'while True: pass' : 'os.read(0, 1)'}
atexit.register(shutdown)
`), { signal: controller.signal, stdin: source, stdout: { async write(bytes) {
      writes.push(bytes.slice());
      if (mode === 'CPU loop') reached();
    } } });
    t.after(async () => { controller.abort(reason); await Promise.allSettled([running]); });
    const rejected = assert.rejects(running, error => error === reason);
    void rejected.catch(() => {});
    await Promise.race([shutdown, running.then(result => { throw new Error('Exited before shutdown blocking: ' + result.stderr); })]);
    // Allow the acknowledged output RPC to return into the noncooperative loop.
    if (mode === 'CPU loop') await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(tracked.handles.size, 1);
    const started = performance.now();
    controller.abort(reason);
    await rejected;
    assert.ok(performance.now() - started < 2000, 'termination interrupts finalization');
    assert.equal(tracked.handles.size, 0);
    assert.equal(tracked.directoryHandles.size, 0);
    assert.deepEqual(await readFuseFile(tracked.fs, '/held'), encode('before abort'));
    assert.deepEqual(writes, [encode('shutdown')]);
    const recovered = await shell.exec(`python3 -c 'print("recovered")'`);
    assert.equal(recovered.exitCode, 0, recovered.stderr);
    assert.equal(recovered.stdout, 'recovered\n');
    assert.deepEqual(writes, [encode('shutdown')], 'no late output after retirement');
    assert.equal(tracked.handles.size, 0);
    assert.equal(tracked.directoryHandles.size, 0);
  });
}

test('built public Python absolute directory symlinks and interleaved retained append handles', { timeout: 30000 }, async t => {
  for (const delay of [0, 1]) await t.test(delay ? 'delayed backend' : 'memory backend', async context => {
    const storage = createMemoryFuseFileSystem();
    await mkdirFusePath(storage, '/work'); await mkdirFusePath(storage, '/tmp');
    const tracked = delayedFileSystem(storage, delay);
    const shell = new Shell({ fs: tracked.fs, cwd: '/work' }).use(pythonCommands({ createWorker }));
    context.after(() => shell.dispose());
    const result = await shell.exec('python -c ' + quote(`
import os
from pathlib import Path
os.symlink('/tmp', '/work/link')
path = Path('/work/link/shared café')
path.write_bytes(b'canonical')
assert Path('/tmp/shared café').read_bytes() == b'canonical'
with open(path, 'a+b', buffering=0) as first, open(path, 'ab', buffering=0) as second:
 first.seek(0)
 second.write(b'2')
 first.write(b'1')
 assert first.tell() == 11
 first.seek(0)
 assert first.read() == b'canonical21'
 os.unlink(path)
 path.write_bytes(b'replacement')
 first.write(b'!')
 first.seek(0)
 assert first.read() == b'canonical21!'
 assert path.read_bytes() == b'replacement'
assert path.read_bytes() == b'replacement'
`));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(storage, '/tmp/shared café'), encode('replacement'));
    assert.equal(tracked.handles.size, 0);
    assert.equal(tracked.directoryHandles.size, 0);
  });
});

test('built public Python retained metadata refuses mutation of replacement pathnames', { timeout: 30000 }, async t => {
  for (const delay of [0, 1]) await t.test(delay ? 'delayed backend' : 'memory backend', async context => {
    const storage = createMemoryFuseFileSystem();
    const tracked = delayedFileSystem(storage, delay);
    const shell = new Shell({ fs: tracked.fs }).use(pythonCommands({ createWorker }));
    context.after(() => shell.dispose());
    await writeFuseFile(storage, '/held', encode('original'), { mode: 0o600 });
    const result = await shell.exec('python -c ' + quote(`
import os, errno
with open('/held', 'r+b', buffering=0) as stream:
 os.rename('/held', '/renamed')
 with open('/held', 'wb') as replacement: replacement.write(b'replacement')
 os.chmod('/held', 0o600)
 for mutate in (lambda: os.fchmod(stream.fileno(), 0o777), lambda: os.fchown(stream.fileno(), 123, 456)):
  try: mutate()
  except OSError as error: assert error.errno == errno.ENOTSUP, repr(error)
  else: raise AssertionError('unsupported retained metadata reported success')
 assert os.stat('/held').st_mode & 0o777 == 0o600
 assert os.fstat(stream.fileno()).st_mode & 0o777 == 0o600
 stream.truncate(3)
 assert stream.read() == b'ori'
`));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await statFusePath(storage, '/held')).mode & 0o777, 0o600);
    assert.equal((await statFusePath(storage, '/renamed')).mode & 0o777, 0o600);
    assert.deepEqual(await readFuseFile(storage, '/held'), encode('replacement'));
    assert.deepEqual(await readFuseFile(storage, '/renamed'), encode('ori'));
    assert.equal(tracked.handles.size, 0);
    assert.equal(tracked.directoryHandles.size, 0);
  });
});

test('built public Python canonical immediate/delayed composed authority and bidirectional effects', { timeout: 60000 }, async t => {
  for (const delayed of [false, true]) await t.test(delayed ? 'delayed backend' : 'memory backend', async context => {
    const root = createMemoryFuseFileSystem(), writable = createMemoryFuseFileSystem(), protectedStorage = createMemoryFuseFileSystem();
    await mkdirFusePath(root, '/work'); await mkdirFusePath(root, '/tmp');
    await mkdirFusePath(protectedStorage, '/empty');
    await writeFuseFile(protectedStorage, '/kept', encode('host protected'));
    await writeFuseFile(writable, '/input', encode('host input'));
    const composed = createMountFuseFileSystem([{ path: '/', core: root, readOnly: false }, { path: '/data', core: writable, readOnly: false }, { path: '/protected', core: createReadOnlyFuseFileSystem(protectedStorage), readOnly: false }]);
    const tracked = delayedFileSystem(composed, delayed ? 1 : 0);
    const shell = new Shell({ fs: tracked.fs, cwd: '/work' }).use(agentCommands()).use(pythonCommands({ createWorker }));
    context.after(() => shell.dispose());
    await writeFuseFile(root, '/work/effects.py', encode(`
import os, errno, tempfile
from pathlib import Path
assert Path('/data/input').read_text() == 'host input'
assert Path('/protected/kept').read_text() == 'host protected'
with open('/data/output', 'w+b') as stream:
 stream.write(b'abcdef'); stream.seek(2); stream.write(b'XY'); stream.seek(0)
 assert stream.read() == b'abXYef'
for mode in ('wb', 'ab', 'r+b'):
 try: open('/protected/kept', mode)
 except OSError as error: assert error.errno == errno.EROFS
 else: raise AssertionError('read-only mutation succeeded')
for mutate in (
 lambda: os.unlink('/protected/kept'),
 lambda: os.rename('/protected/kept', '/protected/renamed'),
 lambda: os.mkdir('/protected/new'),
 lambda: os.rmdir('/protected/empty'),
 lambda: os.truncate('/protected/kept', 0),
):
 try: mutate()
 except OSError as error: assert error.errno == errno.EROFS, repr(error)
 else: raise AssertionError('read-only namespace mutation succeeded')
assert sorted(os.listdir('/protected')) == ['empty', 'kept']
with open('/data/output', 'r+b', buffering=0) as stream:
 os.rename('/data/output', '/data/renamed')
 stream.seek(0); assert stream.read() == b'abXYef'
 stream.seek(6); stream.write(b'!')
assert Path('/data/renamed').read_bytes() == b'abXYef!'
os.rename('/data/renamed', '/data/output')
with open('/data/output', 'r+b', buffering=0) as stream: stream.truncate(6)
try: os.rename('/data/output', '/work/moved')
except OSError as error: assert error.errno == errno.EXDEV
else: raise AssertionError('cross-mount rename succeeded')
assert Path('/data/output').read_bytes() == b'abXYef'
with tempfile.NamedTemporaryFile() as stream:
 stream.write(b'temporary'); stream.flush()
 assert Path(stream.name).read_bytes() == b'temporary'
assert not Path(stream.name).exists()
print('effects passed')
`));
    const first = await shell.exec('python effects.py');
    assert.equal(first.exitCode, 0, first.stderr); assert.equal(first.stdout, 'effects passed\n');
    assert.deepEqual(await readFuseFile(writable, '/output'), encode('abXYef'));
    assert.deepEqual(await readFuseFile(protectedStorage, '/kept'), encode('host protected'));
    assert.deepEqual(await readFuseDirectory(root, '/tmp'), []);
    await writeFuseFile(writable, '/input', encode('host changed'));
    const second = await shell.exec(`python3 -c ${quote("from pathlib import Path; assert Path('/data/input').read_text() == 'host changed'; Path('/data/output').write_bytes(b'reopened')")} ; cat /data/output`);
    assert.equal(second.exitCode, 0, second.stderr); assert.equal(second.stdout, 'reopened');
    assert.deepEqual(await readFuseFile(writable, '/output'), encode('reopened'));
    assert.equal(tracked.handles.size, 0); assert.ok(tracked.operations() > 30);
    assert.equal(tracked.directoryHandles.size, 0);
  });
});

test('built public Python quota admission preserves memory/delayed composed storage and interpreter reuse', { timeout: 30000 }, async t => {
  for (const delay of [0, 1]) await t.test(delay ? 'delayed backend' : 'memory backend', async context => {
    const storage = createMemoryFuseFileSystem(), root = createMemoryFuseFileSystem();
    await writeFuseFile(storage, '/kept', encode('original'));
    const quota = createQuotaFuseFileSystem(storage, { maxBytes: 8 });
    const tracked = delayedFileSystem(createMountFuseFileSystem([{ path: '/', core: root, readOnly: false }, { path: '/quota', core: quota, readOnly: false }, { path: '/readonly', core: createReadOnlyFuseFileSystem(quota), readOnly: false }]), delay);
    const shell = new Shell({ fs: tracked.fs }).use(pythonCommands({ createWorker }));
    context.after(() => shell.dispose());
    const result = await shell.exec('python -c ' + quote(`
import errno
from pathlib import Path
assert Path('/quota/kept').read_bytes() == b'original'
with open('/quota/kept', 'ab', buffering=0) as stream:
 try: stream.write(b'!')
 except OSError as error: assert error.errno == errno.ENOSPC, repr(error)
 else: raise AssertionError('quota growth unexpectedly admitted')
try: open('/readonly/kept', 'wb')
except OSError as error: assert error.errno == errno.EROFS, repr(error)
else: raise AssertionError('readonly mutation unexpectedly admitted')
Path('/recovered').write_text('successful')
print('refusals preserved')
`));
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, 'refusals preserved\n');
    assert.deepEqual(await readFuseFile(storage, '/kept'), encode('original'));
    assert.deepEqual((await readFuseDirectory(storage, '/')).map(entry => new TextDecoder().decode(entry.name)), ['kept']);
    assert.deepEqual(await readFuseFile(root, '/recovered'), encode('successful'));
    assert.equal(tracked.handles.size, 0);
    assert.equal(tracked.directoryHandles.size, 0);
  });
});

test('required Python quota mount supports reads, bounded writes and recovery', { timeout: 30000 }, async t => {
  const root = createMemoryFuseFileSystem(), storage = createMemoryFuseFileSystem();
  await writeFuseFile(storage, '/input', encode('host input'));
  const fs = createMountFuseFileSystem([{ path: '/', core: root, readOnly: false }, { path: '/quota', core: createQuotaFuseFileSystem(storage, { maxBytes: 32 }), readOnly: false }]);
  const shell = new Shell({ fs }).use(pythonCommands({ createWorker }));
  t.after(() => shell.dispose());
  const result = await shell.exec('python -c ' + quote(`
from pathlib import Path
import errno
assert Path('/quota/input').read_text() == 'host input'
Path('/quota/output').write_bytes(b'bounded')
try:
 with open('/quota/output', 'ab', buffering=0) as stream: stream.write(b'x' * 64)
except OSError as error: assert error.errno == errno.ENOSPC, repr(error)
else: raise AssertionError('quota mutation succeeded')
assert Path('/quota/output').read_bytes() == b'bounded'
Path('/quota/output').write_bytes(b'recovered')
`));
  assert.equal(result.exitCode, 0, 'Required quota workflow remains incomplete:\n' + result.stderr);
  assert.deepEqual(await readFuseFile(storage, '/output'), encode('recovered'));
});

test('built public Python setup failure releases capacity for a successful subsequent interpreter', { timeout: 30000 }, async t => {
  let attempts = 0;
  const diagnostics = [];
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(pythonCommands({ maxConcurrentWorkers: 1,
    onDiagnostic: event => diagnostics.push(event),
    createWorker() {
      attempts++;
      return createNodePythonWorker({ trustedPython: true, runtimeModuleURL: attempts === 1
        ? new URL('./missing-runtime.mjs', import.meta.url).href : runtimeModuleURL });
    },
  }));
  t.after(() => shell.dispose());
  const failed = await shell.exec(`python -c 'print("must not execute")'`);
  assert.notEqual(failed.exitCode, 0);
  assert.equal(failed.stderr, 'python: Python runtime or package assets could not be loaded.\n');
  assert.equal(failed.stdout, '');
  assert.ok(diagnostics.some(event => String(event.cause).includes('missing-runtime')));
  const success = await shell.exec(`python3 -c 'print(42)'`);
  assert.equal(success.exitCode, 0, success.stderr); assert.equal(success.stdout, '42\n');
});

test('built public Python cancellation and output exhaustion retire descriptors and permit reuse', { timeout: 45000 }, async t => {
  const tracked = delayedFileSystem(createMemoryFuseFileSystem());
  const shell = new Shell({ fs: tracked.fs }).use(pythonCommands({ createWorker, maxConcurrentWorkers: 1 }));
  t.after(() => shell.dispose());
  const controller = new AbortController();
  let reached;
  const ready = new Promise(resolve => { reached = resolve; });
  const source = "import os; held=open('/held','wb',buffering=0); held.write(b'persisted'); os.write(1,b'ready');\nwhile True: pass";
  const reason = new Error('qualification cancellation');
  const running = shell.exec('python -c ' + quote(source), { signal: controller.signal,
    stdout: { async write(bytes) { assert.deepEqual(bytes, encode('ready')); reached(); } },
  });
  t.after(async () => { controller.abort(reason); await Promise.allSettled([running]); });
  const rejected = assert.rejects(running, error => error === reason);
  await ready; assert.equal(tracked.handles.size, 1); controller.abort(reason); await rejected;
  assert.equal(tracked.handles.size, 0); assert.deepEqual(await readFuseFile(tracked.fs, '/held'), encode('persisted'));
  assert.equal(tracked.directoryHandles.size, 0);
  await assert.rejects(shell.exec(`python -c 'held=open("/exhausted","wb"); print("x" * 10000)'`, { limits: { maxOutputBytes: 16 } }), error => error.limit === 'maxOutputBytes');
  assert.equal(tracked.handles.size, 0);
  assert.equal(tracked.directoryHandles.size, 0);
  const recovered = await shell.exec(`python3 -c 'print("recovered")'`);
  assert.equal(recovered.exitCode, 0, recovered.stderr); assert.equal(recovered.stdout, 'recovered\n');
});

// This scenario starts six isolated interpreters, including three document
// installations. The complete recovery sequence can exceed a minute.
test('built public package offline miss, corrupt local install, integrity failure and subsequent reuse', { timeout: 120000 }, async t => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/work'); await mkdirFusePath(fs, '/tmp');
  const cache = await createOfflineCache(); let requests = 0;
  const provisioning = { cache, offline: true, transport: async () => { requests++; throw new Error('offline transport invoked'); } };
  const shell = new Shell({ fs, cwd: '/work' }).use(pythonCommands({ createWorker, packageProfile: 'documents', provisioning }));
  t.after(() => shell.dispose());
  await writeFuseFile(fs, '/work/broken_fixture-1.0-py3-none-any.whl', encode('not a zip archive'));
  for (const command of ['python -m pip install ./broken_fixture-1.0-py3-none-any.whl', 'python -m pip install safe-bash-unavailable-qualification==1.0']) {
    const result = await shell.exec(command, { signal: t.signal }); assert.notEqual(result.exitCode, 0, command); assert.notEqual(result.stderr, '');
  }
  const success = await shell.exec(`python -c 'import docx, openpyxl, xlsxwriter, fpdf, pypdf; pypdf.qualification_state = 42; print("offline ready")'`, { signal: t.signal });
  assert.equal(success.exitCode, 0, success.stderr); assert.equal(success.stdout, 'offline ready\n');
  const fresh = new Shell({ fs, cwd: '/work' }).use(pythonCommands({ createWorker, packageProfile: 'documents', provisioning }));
  t.after(() => fresh.dispose());
  const reused = await fresh.exec(`python3 -c 'import pypdf; assert not hasattr(pypdf,"qualification_state"); print("fresh")'`, { signal: t.signal });
  assert.equal(reused.exitCode, 0, reused.stderr); assert.equal(reused.stdout, 'fresh\n');
  const corrupt = await createOfflineCache();
  const artifact = [...corrupt.entries].find(([key]) => key.includes('-sha256-'));
  assert.ok(artifact); const damaged = artifact[1].slice(); damaged[0] ^= 1; await corrupt.set(artifact[0], damaged);
  const diagnostics = [];
  const tampered = new Shell({ fs, cwd: '/work' }).use(pythonCommands({ createWorker, packageProfile: 'documents',
    onDiagnostic: event => diagnostics.push(event), provisioning: { ...provisioning, cache: corrupt } }));
  t.after(() => tampered.dispose());
  const failure = await tampered.exec(`python -c 'print("must not execute")'`, { signal: t.signal });
  assert.notEqual(failure.exitCode, 0);
  assert.equal(failure.stderr, 'python: Python runtime or package assets could not be loaded.\n');
  assert.equal(failure.stdout, '');
  assert.ok(diagnostics.some(event => event.failure.category === 'runtime-assets' && String(event.cause).toLowerCase().includes('integrity')));
  const final = await fresh.exec(`python -c 'import pypdf; print("still ready")'`, { signal: t.signal });
  assert.equal(final.exitCode, 0, final.stderr); assert.equal(final.stdout, 'still ready\n'); assert.equal(requests, 0);
});

test('built public package installation cancellation preserves cached environment and retries', { timeout: 45000 }, async t => {
  const cache = await createOfflineCache();
  const before = new Map([...cache.entries].map(([key, bytes]) => [key, bytes.slice()]));
  const controller = new AbortController();
  let reached, release, interrupted = false;
  const ready = new Promise(resolve => { reached = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(pythonCommands({ createWorker,
    packageProfile: 'documents', provisioning: { offline: true, cache: {
      async get(key) {
        if (!interrupted && key.includes('-sha256-')) {
          interrupted = true; reached(); await gate;
        }
        return cache.get(key);
      },
      async set(key, bytes) { await cache.set(key, bytes); },
    } },
  }));
  const reason = new Error('qualification package installation cancellation');
  const running = shell.exec(`python -c 'print("must not execute")'`, { signal: controller.signal });
  const rejected = assert.rejects(running, error => error === reason);
  t.after(async () => { controller.abort(reason); release(); await Promise.allSettled([running]); await shell.dispose(); });
  await ready; controller.abort(reason); release(); await rejected;
  assert.deepEqual(cache.entries, before, 'aborted setup must not publish an altered environment');
  const success = await shell.exec(`python3 -c 'import docx, pypdf; print("retried installation")'`);
  assert.equal(success.exitCode, 0, success.stderr); assert.equal(success.stdout, 'retried installation\n');
});

test('runtime fixture observes a directory cursor until partial enumeration retires it', async () => {
  const storage = createMemoryFuseFileSystem();
  await writeFuseFile(storage, '/first', new Uint8Array([1]));
  await writeFuseFile(storage, '/second', new Uint8Array([2]));
  const tracked = delayedFileSystem(storage, 0);
  const entries = iterateFuseDirectory(tracked.fs, '/');
  try {
    assert.equal((await entries.next()).done, false);
    assert.equal(tracked.directoryHandles.size, 1);
    assert.equal(tracked.handles.size, 0);
  } finally {
    await entries.return();
  }
  assert.equal(tracked.directoryHandles.size, 0);
});

for (const directoryFirst of [false, true]) test(`runtime fixture retains failed releases until retry; directory first: ${directoryFirst}`, async () => {
  const failure = new Error('release failed');
  let fail = true;
  const tracked = delayedFileSystem({
    async open() { return 1n; },
    async opendir() { return 1n; },
    async release() { if (fail) throw failure; },
    async releasedir() { if (fail) throw failure; },
  }, 0);
  const file = await tracked.fs.open(1n);
  const directory = await tracked.fs.opendir(1n);
  await assert.rejects(tracked.fs.release(1n, file), error => error === failure);
  await assert.rejects(tracked.fs.releasedir(1n, directory), error => error === failure);
  assert.equal(tracked.handles.size, 1);
  assert.equal(tracked.directoryHandles.size, 1);
  fail = false;
  if (directoryFirst) {
    await tracked.fs.releasedir(1n, directory);
    assert.equal(tracked.handles.size, 1);
    assert.equal(tracked.directoryHandles.size, 0);
    await tracked.fs.release(1n, file);
    assert.equal(tracked.handles.size, 0);
    return;
  }
  await tracked.fs.release(1n, file);
  assert.equal(tracked.handles.size, 0);
  assert.equal(tracked.directoryHandles.size, 1);
  await tracked.fs.releasedir(1n, directory);
  assert.equal(tracked.directoryHandles.size, 0);
});
