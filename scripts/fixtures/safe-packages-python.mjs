import { writeFuseFile } from '@poe-platform/safe-fs/core';
import assert from 'node:assert/strict';
import { Shell, FsError, pythonCommands, pythonExecutorCommands as rootPython } from '@poe-platform/safe-bash';
import { createMemoryFuseFileSystem, createMountFuseFileSystem, createReadOnlyFuseFileSystem } from '@poe-platform/safe-fs/core';
import { FsError as ContractError } from '@poe-platform/safe-bash/contracts';
import { pythonExecutorCommands, PythonFailure } from '@poe-platform/safe-bash/commands/python/executor';
import { PythonFailure as EntryFailure } from '@poe-platform/safe-bash/commands/python';
import { createNodePythonWorker } from '@poe-platform/safe-bash/commands/python/node';
import { createPythonWorkerRequest } from '@poe-platform/safe-bash/commands/python/worker';
import { getCommandArguments } from '@poe-platform/safe-bash/contracts/command';

assert.equal(rootPython, pythonExecutorCommands);
assert.equal(PythonFailure, EntryFailure);
assert.equal(FsError, ContractError);
assert.equal(typeof createNodePythonWorker, 'function');
assert.equal(typeof createPythonWorkerRequest, 'function');
// Exercise the installed default interpreter, including its WASM and embedded
// standard library. An injected executor cannot detect missing runtime packages.
const wasiFs = createMemoryFuseFileSystem();
const wasiShell = new Shell({ fs: wasiFs, cwd: '/', env: {} }).use(pythonCommands());
try {
  await writeFuseFile(wasiFs, '/helper.py', new TextEncoder().encode('answer = 42'));
  await writeFuseFile(wasiFs, '/stdlib.py', new TextEncoder().encode(`import ast, asyncio, json, pathlib, unittest, helper
tree = ast.parse("async def answer(): return 42")
class StandardLibraryTest(unittest.TestCase):
    def test_ast(self):
        self.assertEqual(tree.body[0].name, "answer")
        self.assertEqual(helper.answer, 42)
suite = unittest.defaultTestLoader.loadTestsFromTestCase(StandardLibraryTest)
result = unittest.TextTestRunner().run(suite)
assert result.wasSuccessful()
print(json.dumps([node.name for node in ast.walk(tree) if isinstance(node, ast.AsyncFunctionDef)]))
`));
  const result = await wasiShell.exec('python3 /stdlib.py');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '["answer"]\n');
  assert.ok(result.stderr.includes('Ran 1 test'), result.stderr);
  const failed = await wasiShell.exec('python -c "import unittest; unittest.TestCase().assertEqual(1, 2)"');
  assert.equal(failed.exitCode, 1);
  assert.ok(failed.stderr.includes('AssertionError: 1 != 2'), failed.stderr);
  for (const code of ['import asyncio; asyncio.new_event_loop()', "import subprocess; subprocess.run([\"python3\", \"-V\"])"]) {
    const unsupported = await wasiShell.exec("python3 -c '" + code + "'");
    assert.equal(unsupported.exitCode, 1);
    assert.ok(unsupported.stderr.includes('OSError: [Errno 58]'), unsupported.stderr);
  }
} finally {
  await wasiShell.dispose();
  await wasiFs.destroy();
}
// The default interpreter must use the canonical filesystem lazily, including
// readonly opens and closes, without walking a mounted repository at startup.
const scratch = createMemoryFuseFileSystem();
const repository = createMemoryFuseFileSystem();
await writeFuseFile(repository, '/answer.py', new TextEncoder().encode('answer = 42\n'));
let reads = 0;
const read = repository.read;
repository.read = async (...args) => { reads++; return read(...args); };
repository.readdir = async () => { throw new Error('Python enumerated an unrelated repository'); };
const readonly = createReadOnlyFuseFileSystem(repository);
const mounted = createMountFuseFileSystem([
  { path: '/', core: scratch, readOnly: false },
  { path: '/repo', core: readonly, readOnly: false },
]);
const lazyShell = new Shell({ fs: mounted, cwd: '/', env: {} }).use(pythonCommands());
try {
  const startup = await lazyShell.exec("python3 -c 'print(42)'");
  assert.equal(startup.exitCode, 0, startup.stderr);
  assert.equal(startup.stdout, '42\n');
  assert.equal(reads, 0, 'startup must not fetch mounted file contents');
  const result = await lazyShell.exec(`python3 -c 'import ast, errno
with open("/repo/answer.py") as source:
 assert isinstance(ast.parse(source.read()).body[0], ast.Assign)
try: open("/repo/answer.py", "w")
except OSError as error: assert error.errno == errno.EROFS
else: raise AssertionError("readonly write succeeded")
print("lazy readonly")'`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'lazy readonly\n');
  assert.ok(reads > 0);
} finally {
  await lazyShell.dispose();
  await mounted.destroy();
  await readonly.destroy();
  await repository.destroy();
  await scratch.destroy();
}
// Load the actual packed worker asset without downloading a Python runtime.
const worker = createNodePythonWorker({ trustedPython: true,
  runtimeModuleURL: 'data:text/javascript,export async function loadPyodide(){throw new Error("packed-runtime-reached")}',
  indexURL: '/fixture/',
});
let unsubscribe;
let deadline;
try {
  const received = new Promise((resolve, reject) => {
    unsubscribe = worker.subscribe(resolve, reject);
    deadline = setTimeout(() => reject(new Error('Packed Python worker did not start')), 10_000);
  });
  worker.postMessage({ type: 'start', shared: new SharedArrayBuffer(1024),
    invocation: { args: ['-c', 'pass'], cwd: '/', env: {} }, runtimeMount: '/runtime', maxTransferBytes: 128 });
  const message = await received;
  assert.equal(message.type, 'error');
  assert.match(message.message, /packed-runtime-reached/);
} finally { clearTimeout(deadline); unsubscribe?.(); await worker.terminate(); }
const fs = createMemoryFuseFileSystem();
await writeFuseFile(fs, '/input', new Uint8Array([0, 255, 42]));
await writeFuseFile(fs, '/run.sh', new TextEncoder().encode('python3 -c pass "two words" | python -c copy'));
let retired = 0;
const starts = [];
let binaryArguments = false;
const options = { createCapabilities(context) {
  const args = getCommandArguments(context);
  if (context.argumentValues !== undefined) assert.equal(args, context.argumentValues);
  if (context.args.length === 4) {
    assert.deepEqual(args.bytes(2), new Uint8Array([255]));
    assert.deepEqual(args.bytes(3), new Uint8Array([254]));
    binaryArguments = true;
  }
  return {};
}, createExecutor: () => ({
  async run(start) {
    starts.push(start.invocation.args);
    start.onReady();
    if (start.invocation.args[1] === 'copy') {
      const bytes = await start.dispatch({ op: 'stdin', args: [3] });
      await start.dispatch({ op: 'stdout', args: [Array.from(bytes)] });
    } else {
      await assert.rejects(start.dispatch({ op: 'stat', args: ['/missing'] }), error => error instanceof FsError && error.code === 'ENOENT');
      const handle = await start.dispatch({ op: 'open', args: ['/input', 0] });
      const bytes = await start.dispatch({ op: 'read', args: [handle, 3, 0] });
      await start.dispatch({ op: 'close', args: [handle] });
      await start.dispatch({ op: 'stdout', args: [Array.from(bytes)] });
    }
    return 0;
  },
  terminate() { retired++; },
}) };
const shell = new Shell({ fs: fs }).use(pythonExecutorCommands(options));
try {
  const result = await shell.exec('sh /run.sh');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.stdoutBytes, new Uint8Array([0, 255, 42]));
  assert.ok(starts.some(args => JSON.stringify(args) === JSON.stringify(['-c', 'pass', 'two words'])));
  assert.equal(retired, 2);
  assert.equal((await shell.exec(String.raw`python -c pass $'\xff' $'\xfe'`)).exitCode, 0);
  assert.equal(binaryArguments, true);
  shell.use(pythonExecutorCommands(options));
  await assert.rejects(shell.exec('python -c pass'), /Command already registered: python/);
} finally { await shell.dispose(); }

let entered;
const started = new Promise(resolve => { entered = resolve; });
let cancelled = false;
const cancelling = new Shell({ fs: fs }).use(pythonExecutorCommands({ createExecutor: () => ({
  async run(start) {
    start.onReady();
    entered();
    await new Promise(resolve => start.signal.addEventListener('abort', resolve, { once: true }));
    cancelled = true;
    return 130;
  },
  terminate() {},
}) }));
const execution = cancelling.exec('python -c pass').catch(() => undefined);
await started;
await cancelling.dispose();
await execution;
assert.equal(cancelled, true);
console.log('Packed Python imports, identity, VFS script, binary pipe, registration and cancellation passed');
