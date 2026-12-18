import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createFdCommand } from './index.js';

for (const [left, right] of [
  [['--exact-depth', '1'], ['--min-depth', '1']],
  [['--exact-depth=0'], ['--min-depth=0']],
  [['--exact-depth', '1'], ['--max-depth', '2']],
  [['--exact-depth=1'], ['-d1']],
  [['--exact-depth=0'], ['-d', '0']],
  [['--prune'], ['--size', '0b']],
  [['--prune'], ['--size=0b']],
  [['--prune'], ['-S', '0b']],
  [['--prune'], ['-S0b']],
  [['--prune'], ['--exact-depth', '1']],
  [['--prune'], ['--exact-depth=0']],
] as const) for (const args of [[...left, ...right], [...right, ...left]]) {
  test(`reject depth/prune conflict before filesystem access: ${args.join(' ')}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/a', new Uint8Array());
    const reads = (['lookup', 'getattr', 'opendir', 'readdir', 'open'] as const).map(operation =>
      t.mock.method(fs, operation));
    let stdout = '', stderr = '';
    const result = await createFdCommand().execute({
      command: 'fd', args: ['-I', ...args], cwd: '/work', fs, env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 2, stderr);
    assert.equal(stdout, '');
    assert.ok(stderr.includes('cannot be combined'));
    for (const read of reads) assert.equal(read.mock.callCount(), 0);
  });
}

for (const [args, expected] of [
  [['--exact-depth=1'], 'a\nsub/\n'],
  [['--min-depth=2'], 'sub/b\n'],
  [['-d1'], 'a\nsub/\n'],
  [['--prune'], 'a\nsub/\n'],
  [['-S0b', '-tf'], 'a\nsub/b\n'],
  [['--min-depth=2', '-d1'], ''],
  [['-d1', '--min-depth=2'], ''],
  [['--exact-depth=0'], ''],
  [['--prune', '--min-depth=2', '-d2'], 'sub/b\n'],
  [['--exact-depth=2', '-S0b', '-tf'], 'sub/b\n'],
] as const) {
  test(`valid depth/prune filters retain search results: ${args.join(' ')}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, '/work/sub', { recursive: true });
    for (const name of ['a', 'sub/b']) await writeFuseFile(fs, '/work/' + name, new Uint8Array());
    let stdout = '', stderr = '';
    const result = await createFdCommand().execute({
      command: 'fd', args: ['-I', ...args], cwd: '/work', fs, env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.equal(stdout, expected);
  });
}
