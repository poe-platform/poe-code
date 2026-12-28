import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './commands/node/index.js';

const source = 'console.log(JSON.stringify(process.argv))';

for (const [args, expected] of [
  [['-'], ['-']],
  [['-', 'alpha', '--beta'], ['-', 'alpha', '--beta']],
  [[], []],
  [['--input-type=commonjs', '-', 'alpha'], ['-', 'alpha']],
  [['--input-type=module', '-', 'alpha'], ['-', 'alpha']],
  [['--input-type=commonjs'], []],
  [['--input-type=module'], []],
  [['--'], []],
  [['--', '-', 'alpha', '--beta'], ['-', 'alpha', '--beta']],
  [['-e', source, 'alpha'], ['alpha']],
  [['script.cjs', 'alpha', '--beta'], ['/script.cjs', 'alpha', '--beta']],
] as const) {
  test(`node ${JSON.stringify(args)} preserves process.argv`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, '/script.cjs', new TextEncoder().encode(source));
    let stdout = '', stderr = '';
    const result = await createNodeCommand().execute({
      command: 'node', args, fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: toByteSource(source),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.equal(stdout, JSON.stringify(['/virtual/bin/node', ...expected]) + '\n');
  });
}

test('stdin keeps its diagnostic filename', async () => {
  let stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['-'], fs: createMemoryFuseFileSystem(), cwd: '/', env: {},
    signal: new AbortController().signal, stdin: toByteSource('throw new Error("stdin failure")'),
    stdout: { async write() { assert.fail('unexpected stdout'); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /stdin failure/);
  assert.match(stderr, /\[stdin\]/);
});
