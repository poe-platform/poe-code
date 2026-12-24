import assert from 'node:assert/strict';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import workerThreads from 'node:worker_threads';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { defaultPythonCommands } from './default-runtime.js';

test('default Python reuses compiled code with fresh workers and guest state after failure and cancellation', async t => {
  const Worker = workerThreads.Worker;
  const modules: (WebAssembly.Module | undefined)[] = [];
  let compiled: WebAssembly.Module | undefined;
  let publications = 0, terminations = 0;
  const constructor = t.mock.method(workerThreads, 'Worker', class extends Worker {
    constructor(filename: string | URL, options: workerThreads.WorkerOptions) {
      modules.push(options.workerData.module);
      super(filename, options);
      this.on('message', message => {
        if (message.type === 'module') { compiled = message.module; publications++; }
      });
      this.on('exit', () => { terminations++; });
    }
  });
  syncBuiltinESMExports();
  t.after(() => { constructor.mock.restore(); syncBuiltinESMExports(); });
  async function run(source: string, cancel = false) {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error('cancel cached interpreter');
    let stdout = '', stderr = '';
    try {
      const result = defaultPythonCommands[0]!.execute({
        command: 'python', args: ['-u', '-c', source], cwd: '/', env: {}, fs,
        signal: controller.signal, stdin: toByteSource(''), stdinIsDefault: true,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); if (cancel) controller.abort(reason); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      if (cancel) { await assert.rejects(async () => result, error => error === reason); return; }
      return { ...await result, stdout, stderr };
    } finally { await fs.destroy(); }
  }
  assert.deepEqual(await run('import builtins, os\nbuiltins.previous = True\nos.environ["PREVIOUS"] = "yes"\nraise SystemExit(7)'), { exitCode: 7, stdout: '', stderr: '' });
  assert.ok(compiled instanceof WebAssembly.Module, 'publish the bounded module for subsequent workers');
  await run('print("started")\nwhile True: pass', true);
  const source = 'import builtins, os\nassert not hasattr(builtins, "previous")\nassert "PREVIOUS" not in os.environ\nprint(sum(range(10000)))';
  const results = await Promise.all([run(source), run(source)]);
  for (const result of results) assert.deepEqual(result, { exitCode: 0, stdout: '49995000\n', stderr: '' });
  assert.equal(modules.length, 4);
  assert.equal(modules[0], undefined);
  for (const module of modules.slice(1)) assert.equal(module, compiled);
  assert.equal(publications, 1, 'warm workers must not read, instrument or compile the binary again');
  assert.equal(terminations, 4, 'every invocation retires its own worker');
});
