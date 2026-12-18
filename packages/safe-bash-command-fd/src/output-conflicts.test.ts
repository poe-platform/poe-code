import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createFdCommand } from './index.js';

for (const [details, conflicting] of [
  ['-l', ['--format', '{}']],
  ['-l', ['-0']],
  ['-l', ['-a']],
  ['--list-details', ['--format={}']],
  ['--list-details', ['--print0']],
  ['--list-details', ['--absolute-path']],
] as const) for (const args of [[details, ...conflicting], [...conflicting, details]]) {
  test(`reject conflicting output options before traversal: ${args.join(' ')}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/a', new Uint8Array());
    const getattr = t.mock.method(fs, 'getattr');
    const lookup = t.mock.method(fs, 'lookup');
    const opendir = t.mock.method(fs, 'opendir');
    let stdout = '', stderr = '';
    const invoke = t.mock.fn(async () => ({ exitCode: 0 }));
    const result = await createFdCommand().execute({
      command: 'fd', args: ['-I', ...args], cwd: '/work', env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      invoke,
    });
    assert.equal(result.exitCode, 2);
    assert.equal(stdout, '');
    assert.ok(stderr.includes('--list-details'));
    assert.equal(invoke.mock.callCount(), 0);
    assert.equal(getattr.mock.callCount(), 0);
    assert.equal(lookup.mock.callCount(), 0);
    assert.equal(opendir.mock.callCount(), 0);
  });
}

test('ordinary detailed listing still invokes ls', async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, '/work');
  await writeFuseFile(fs, '/work/a', new Uint8Array());
  const calls: string[][] = [];
  let stderr = '';
  const result = await createFdCommand().execute({
    command: 'fd', args: ['-I', '-l'], cwd: '/work', env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() { assert.fail('ls owns detailed output'); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    async invoke(command, args) { calls.push([command, ...args]); return { exitCode: 0 }; },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(calls, [['ls', '-lhd', './a']]);
});
