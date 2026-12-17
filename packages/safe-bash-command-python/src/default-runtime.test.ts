import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile, statFusePath, symlinkFusePath } from '@poe-code/safe-fs/core';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';
import { bindFileOutputBudget } from 'safe-bash-contracts/filesystem-output-budget';
import { createPythonCommands, pythonCommands } from './index.js';

const encoder = new TextEncoder();
async function fixture(args: string[], overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work');
  let stdout = '', stderr = '';
  const context: CommandContext = {
    command: 'python3', args, cwd: '/work', env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(''), stdinIsDefault: true,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...overrides,
  };
  return { context, fs, async run() {
    const result = await createPythonCommands()[1]!.execute(context);
    return { ...result, stdout, stderr };
  } };
}

test('default command and stdin use the clean actual main module', async () => {
  const source = `assert sorted(name for name in globals() if not name.startswith('__')) == []
import __main__, sys
assert globals() is vars(__main__)
assert sys.argv[1:] == ['argument']
print('clean')`;
  for (const args of [['-c', source, 'argument'], ['-', 'argument']]) {
    const f = await fixture(args, { stdin: toByteSource(source), stdinIsDefault: false });
    const result = await f.run();
    assert.deepEqual(result, { exitCode: 0, stdout: 'clean\n', stderr: '' });
  }
});

test('default missing script uses the CPython launcher diagnostic', async () => {
  for (const command of ['python', 'python3']) {
    const result = await (await fixture(['missing.py'], { command })).run();
    assert.deepEqual(result, { exitCode: 2, stdout: '', stderr: `${command}: can't open file '/work/missing.py': [Errno 44] No such file or directory\n` });
  }
});

test('default script traceback contains only guest frames', async () => {
  const f = await fixture(['failure.py']);
  await writeFuseFile(f.fs, '/work/failure.py', encoder.encode('def fail():\n    raise ValueError("guest")\nfail()\n'));
  const result = await f.run();
  assert.deepEqual(result, { exitCode: 1, stdout: '', stderr: 'Traceback (most recent call last):\n  File "/work/failure.py", line 3, in <module>\n    fail()\n  File "/work/failure.py", line 2, in fail\n    raise ValueError("guest")\nValueError: guest\n' });
});

test('default command and stdin tracebacks omit launcher frames', async () => {
  for (const [args, filename] of [[['-c', 'raise ValueError("guest")'], '<string>'], [['-'], '<stdin>']] as const) {
    const f = await fixture([...args], { stdin: toByteSource('raise ValueError("guest")'), stdinIsDefault: false });
    assert.deepEqual(await f.run(), { exitCode: 1, stdout: '', stderr: `Traceback (most recent call last):\n  File "${filename}", line 1, in <module>\nValueError: guest\n` });
  }
});

test('default script compilation errors omit launcher and runpy frames', async () => {
  const f = await fixture(['syntax.py']);
  await writeFuseFile(f.fs, '/work/syntax.py', encoder.encode('if True\n'));
  assert.deepEqual(await f.run(), { exitCode: 1, stdout: '', stderr: '  File "/work/syntax.py", line 1\n    if True\n           ^\nSyntaxError: expected \':\'\n' });
});

test('default launcher preserves guest exception hooks and SystemExit', async () => {
  const hook = await fixture(['-c', 'import sys\ndef hook(kind, error, tb):\n print(kind.__name__, str(error), tb.tb_frame.f_code.co_filename, tb.tb_next)\nsys.excepthook = hook\nraise ValueError("guest")']);
  assert.deepEqual(await hook.run(), { exitCode: 1, stdout: 'ValueError guest <string> None\n', stderr: '' });
  assert.deepEqual(await (await fixture(['-c', 'raise SystemExit(7)'])).run(), { exitCode: 7, stdout: '', stderr: '' });
});

for (const name of ['emit_event.py', 'inspect_presentation_package_integrity.py', 'inspect_presentation_layout_geometry.py', 'render_docx.py', 'render_slides.py', 'render_and_diff.py']) {
  test(`default Python evaluates actual source in ${name}`, async () => {
    const f = await fixture([name]);
    await writeFuseFile(f.fs, '/work/' + name, encoder.encode('print("real source")\nraise RuntimeError("actual failure")'));
    const result = await f.run();
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stdout, 'real source\n');
    assert.match(result.stderr, /RuntimeError: actual failure/);
  });
}

test('default plugin registers real interpreters and missing scripts fail', async () => {
  const names: string[] = [];
  pythonCommands().setup({ commands: { register(command) { names.push(command.name); } } } as Parameters<ReturnType<typeof pythonCommands>['setup']>[0]);
  assert.deepEqual(names, ['python', 'python3']);
  const f = await fixture(['emit_event.py']);
  assert.equal((await f.run()).exitCode, 2);
});

test('default Python runs ast and unittest, preserving failing test diagnostics', async () => {
  const f = await fixture(['-c', 'import ast, unittest\nassert isinstance(ast.parse("x = 42").body[0], ast.Assign)\nclass T(unittest.TestCase):\n def test_real(self): self.assertEqual(1, 2)\nunittest.main()']);
  const result = await f.run();
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /AssertionError: 1 != 2/);
  assert.match(result.stderr, /FAILED \(failures=1\)/);
});

test('default Python runs computation-only asyncio coroutines', async () => {
  const f = await fixture(['-c', 'import asyncio\nasync def main(): return 42\nprint(asyncio.run(main()))']);
  const result = await f.run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '42\n');
  assert.equal(result.stderr, '');
});

test('default Python schedules asyncio tasks, timers, cancellation and virtual file writes', async () => {
  const f = await fixture(['-c', `import asyncio, contextvars, gc, time
value = contextvars.ContextVar('value', default=0)
async def child(number):
 value.set(number)
 await asyncio.sleep(0)
 return value.get()
async def main():
 assert await asyncio.gather(child(20), child(22)) == [20, 22]
 assert value.get() == 0
 closed = asyncio.Event()
 async def values():
  try: yield 42
  finally: closed.set()
 iterator = values()
 assert await anext(iterator) == 42
 del iterator
 gc.collect()
 await asyncio.wait_for(closed.wait(), 0.1)
 started = time.monotonic()
 await asyncio.sleep(0.002)
 assert time.monotonic() - started >= 0.002
 try:
  await asyncio.wait_for(asyncio.Event().wait(), 0.002)
 except TimeoutError:
  pass
 else:
  raise AssertionError('timeout ignored')
 async def pending():
  try:
   await asyncio.Future()
  finally:
   with open('cancelled.txt', 'w') as output: output.write('cancelled')
 asyncio.create_task(pending())
 await asyncio.sleep(0)
 return 42
print(asyncio.run(main()))
print(asyncio.run(child(7)))`]);
  const result = await f.run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '42\n7\n');
  assert.equal(result.stderr, '');
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, '/work/cancelled.txt')), 'cancelled');
});

test('default Python runs isolated async unit tests and preserves assertion failures', async () => {
  const f = await fixture(['-m', 'unittest', 'test_async']);
  await writeFuseFile(f.fs, '/work/test_async.py', encoder.encode(`import asyncio, unittest
class TestAsync(unittest.IsolatedAsyncioTestCase):
 async def asyncSetUp(self):
  self.value = await asyncio.sleep(0, result=42)
 async def test_pass(self):
  self.assertEqual(self.value, 42)
 async def test_fail(self):
  self.assertEqual(self.value, 43)
 async def asyncTearDown(self):
  await asyncio.sleep(0)
`));
  const result = await f.run();
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /AssertionError: 42 != 43/);
  assert.match(result.stderr, /Ran 2 tests/);
  assert.match(result.stderr, /FAILED \(failures=1\)/);
  assert.doesNotMatch(result.stderr, /ERROR|never awaited|Exception ignored/);
});

test('default asyncio still rejects sockets, subprocesses and descriptor polling', async () => {
  const f = await fixture(['-c', `import asyncio
async def main():
 for operation in [lambda: asyncio.open_connection('127.0.0.1', 80), lambda: asyncio.create_subprocess_exec('echo', 'host')]:
  try: await operation()
  except (OSError, NotImplementedError): pass
  else: raise AssertionError('host authority')
 try: asyncio.get_running_loop().add_reader(0, lambda: None)
 except NotImplementedError: pass
 else: raise AssertionError('descriptor polling')
 return 'isolated'
print(asyncio.run(main()))`]);
  const result = await f.run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'isolated\n');
  assert.equal(result.stderr, '');
});

test('default Python preserves cwd, stdin, Unicode arguments, and virtual file writes', async () => {
  const f = await fixture(['-c', 'import os, sys\nassert os.getcwd() == "/work"\nassert sys.argv[1] == "żółw"\nopen("result.txt", "w").write(sys.stdin.read())\nprint(open("/work/input.txt").read())', 'żółw'], { stdin: toByteSource('from stdin'), stdinIsDefault: false });
  await writeFuseFile(f.fs, '/work/input.txt', encoder.encode('virtual input'));
  const result = await f.run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'virtual input\n');
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, '/work/result.txt')), 'from stdin');
});

test('default Python can cancel a running tight CPU loop', { timeout: 10_000 }, async () => {
  const controller = new AbortController(), reason = new Error('cancel running Python');
  let started = false;
  const f = await fixture(['-u', '-c', 'print("started")\nwhile True: pass'], {
    signal: controller.signal,
    stdout: { async write() { started = true; setTimeout(() => controller.abort(reason), 20); } },
  });
  await assert.rejects(f.run(), error => error === reason);
  assert.equal(started, true);
  assert.equal((await (await fixture(['-c', 'print(42)'])).run()).stdout, '42\n');
});

test('default Python honors timeout even without guest I/O', { timeout: 10_000 }, async () => {
  const f = await fixture(['-c', 'while True: pass'], { signal: AbortSignal.timeout(200) });
  await assert.rejects(f.run(), { name: 'TimeoutError' });
});

test('default Python caps stdout and stderr before retaining unbounded output', async () => {
  for (const stream of ['stdout', 'stderr'] as const) {
    const f = await fixture(['-c', `import sys\nwhile True: sys.${stream}.write("x" * 65536)`]);
    const result = await f.run();
    assert.equal(result.exitCode, 1);
    assert.ok(result[stream].length <= 1024 * 1024 + 200);
    assert.match(result.stderr, /output.*limit/i);
  }
});

test('default Python propagates a shell output failure and terminates its worker', async () => {
  const failure = new Error('shell output exhausted');
  const f = await fixture(['-u', '-c', 'while True: print("x")'], { stdout: { async write() { throw failure; } } });
  await assert.rejects(f.run(), error => error === failure);
});

test('default Python ignores unrelated large files without enumerating the filesystem', async () => {
  const f = await fixture(['-c', 'print(42)']);
  await writeFuseFile(f.fs, '/work/large.bin', new Uint8Array(32 * 1024 * 1024 + 1));
  f.fs.readdir = async () => { assert.fail('unrequested directory listing'); };
  f.fs.read = async () => { assert.fail('unrequested file read'); };
  const result = await f.run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '42\n');
});

test('default Python resolves symlinks only when accessed', async () => {
  const f = await fixture(['-c', 'import os\nassert os.readlink("link") == "/etc/passwd"\nassert not os.path.exists("link")\nprint(open("alias").read())']);
  await symlinkFusePath(f.fs, '/etc/passwd', '/work/link');
  await writeFuseFile(f.fs, '/work/input', encoder.encode('virtual'));
  await symlinkFusePath(f.fs, 'input', '/work/alias');
  f.fs.readdir = async () => { assert.fail('unrequested directory listing'); };
  const result = await f.run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'virtual\n');
});

test('shell character devices do not prevent ordinary Python execution', async () => {
  const f = await fixture(['-c', 'print(42)']);
  const readdir = f.fs.readdir.bind(f.fs);
  f.fs.readdir = async (...args) => {
    const result = await readdir(...args);
    return { ...result, entries: result.entries.map(entry => new TextDecoder().decode(entry.name) === 'device'
      ? { ...entry, type: 'character' as const } : entry) };
  };
  await writeFuseFile(f.fs, '/work/device', new Uint8Array());
  const result = await f.run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '42\n');
});

test('default Python bounds stdin without bounding untouched filesystem entries', async () => {
  const input = await fixture(['-c', 'import sys; sys.stdin.buffer.read()'], { stdinIsDefault: false, stdin: toByteSource(new Uint8Array(32 * 1024 * 1024 + 1)) });
  assert.equal((await input.run()).exitCode, 1);
  const tree = await fixture(['-c', 'pass']);
  for (let index = 0; index < 4096; index++) await writeFuseFile(tree.fs, '/work/' + index, new Uint8Array());
  const result = await tree.run();
  assert.equal(result.exitCode, 0, result.stderr);
});

test('default Python synchronizes creates, changes and removals without rewriting unchanged inputs', async () => {
  const cleanups: (() => void | Promise<void>)[] = [];
  const f = await fixture(['-c', 'import os\nos.mkdir("new")\nopen("new/output", "w").write("changed")\nos.unlink("delete")\nos.rmdir("empty")'], { registerCleanup: cleanup => { cleanups.push(cleanup); } });
  await mkdirFusePath(f.fs, '/work/empty');
  await writeFuseFile(f.fs, '/work/delete', encoder.encode('remove'));
  await writeFuseFile(f.fs, '/work/unchanged', encoder.encode('input'));
  let written = 0;
  bindFileOutputBudget(f.context, sink => sink, async (bytes, write) => { written += bytes.length; return write(); });
  const result = await f.run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(written, 7);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, '/work/new/output')), 'changed');
  await assert.rejects(statFusePath(f.fs, '/work/delete'), { code: 'ENOENT' });
  await assert.rejects(statFusePath(f.fs, '/work/empty'), { code: 'ENOENT' });
  for (const cleanup of cleanups) await cleanup();
});

test('default Python supports native flags, modules, stdin and actual version output', async () => {
  for (const args of [['-Sc', 'print(42)'], ['-W', 'ignore', '-cprint(42)'], ['-Xutf8', '-c', 'print(42)'], ['-m', 'answer'], ['-']]) {
    const f = await fixture(args, { stdinIsDefault: false, stdin: toByteSource('print(42)') });
    await writeFuseFile(f.fs, '/work/answer.py', encoder.encode('print(42)'));
    const result = await f.run();
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '42\n');
  }
  const version = await (await fixture(['--version'])).run();
  assert.equal(version.exitCode, 0);
  assert.match(version.stdout, /^Python 3\.12\.0/);
});

test('default Python bounds file growth and WebAssembly memory', async () => {
  for (const source of ['open("large.bin", "wb").truncate(2**30)', 'x = bytearray(512 * 1024 * 1024)']) {
    const result = await (await fixture(['-c', source])).run();
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /(?:file.*limit|MemoryError)/i);
  }
});

test('default Python exposes only virtual files and explicit environment, no JS, process or network bridge', async () => {
  const f = await fixture(['-c', `import os, importlib
assert os.environ.get('ONLY_GUEST') == 'yes'
assert 'PATH' not in os.environ
for path in ['/etc/passwd', '/proc/self/environ', '/../../etc/passwd']:
 try: open(path).read()
 except OSError: pass
 else: raise AssertionError(path)
for module in ['js', 'pyodide']:
 try: importlib.import_module(module)
 except ImportError: pass
 else: raise AssertionError(module)
import socket, subprocess
try: socket.socket().connect(('127.0.0.1', 80))
except OSError: pass
else: raise AssertionError('host network')
try: subprocess.run(['echo', 'host process'])
except OSError: pass
else: raise AssertionError('host process')
try: os.system('echo host process')
except (AttributeError, OSError): pass
else: raise AssertionError('host process')
print('isolated')`], { env: { ONLY_GUEST: 'yes' } });
  const result = await f.run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'isolated\n');
});
