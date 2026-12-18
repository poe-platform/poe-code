import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createFdCommand } from './index.js';

// fd v10.2.0's execs group conflicts with quiet, max-one and max-results,
// including an explicit unlimited result count.
const executions = [['-x', 'echo', ';'], ['-X', 'echo', ';'], ['-l']];
const limits = [['-q'], ['-1'], ['--max-results', '1'], ['--max-results=0']];

for (const execution of executions) for (const limit of limits) {
  for (const args of [[...execution, ...limit], [...limit, ...execution]]) {
    test(`reject execution/result conflict before filesystem access: ${args.join(' ')}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await mkdirFusePath(fs, '/work');
      await writeFuseFile(fs, '/work/a', new Uint8Array());
      const reads = (['lookup', 'getattr', 'opendir', 'readdir', 'open'] as const).map(operation =>
        t.mock.method(fs, operation));
      const invoke = t.mock.fn(async () => ({ exitCode: 0 }));
      let stdout = '', stderr = '';
      const result = await createFdCommand().execute({
        command: 'fd', args: ['-I', ...args], cwd: '/work', fs, env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        invoke,
      });
      assert.equal(result.exitCode, 2, stderr);
      assert.equal(stdout, '');
      assert.ok(stderr.includes('cannot be combined'));
      assert.equal(invoke.mock.callCount(), 0);
      for (const read of reads) assert.equal(read.mock.callCount(), 0);
    });
  }
}

for (const args of [...executions, ...limits]) {
  test(`standalone execution or result option still works: ${args.join(' ')}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, '/work');
    for (const name of ['a', 'b']) await writeFuseFile(fs, '/work/' + name, new Uint8Array());
    const calls: string[][] = [];
    let stdout = '', stderr = '';
    const result = await createFdCommand().execute({
      command: 'fd', args: ['-I', ...args], cwd: '/work', fs, env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      async invoke(command, values) { calls.push([command, ...values]); return { exitCode: 0 }; },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    if (args[0] === '-x') assert.deepEqual(calls, [['echo', './a'], ['echo', './b']]);
    else if (args[0] === '-X') assert.deepEqual(calls, [['echo', './a', './b']]);
    else if (args[0] === '-l') assert.deepEqual(calls, [['ls', '-lhd', './a', './b']]);
    else {
      assert.deepEqual(calls, []);
      assert.equal(stdout, args[0] === '-q' ? '' : args[0] === '--max-results=0' ? 'a\nb\n' : 'a\n');
    }
  });
}
