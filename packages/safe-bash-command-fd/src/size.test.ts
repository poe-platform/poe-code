import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createFdCommand, evalSyncFd, type SyncFdVfsNode } from './index.js';

// The normal fd command requires a unit and reports invalid sizes as usage errors.
for (const [size, expected] of [
  ['1', undefined], ['+1', undefined], ['-1', undefined],
  ['1b', 'one\n'], ['+1b', 'one\ntwo\n'], ['-1b', 'empty\none\n'],
] as const) test(`fd size filter parity: ${size}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, '/work');
  const children = [
    { name: 'empty', type: 'file', size: 0 },
    { name: 'one', type: 'file', size: 1 },
    { name: 'two', type: 'file', size: 2 },
  ] satisfies NonNullable<SyncFdVfsNode['children']>;
  for (const entry of children) await writeFuseFile(fs, '/work/' + entry.name, new Uint8Array(entry.size));
  const args = ['-I', '-S', size];
  let stdout = '', stderr = '';
  const result = await createFdCommand().execute({
    command: 'fd', args, cwd: '/work', env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    async invoke() { assert.fail('size filtering must not execute commands'); },
  });
  assert.deepEqual({ ...result, stdout, stderr }, expected === undefined
    ? { exitCode: 2, stdout: '', stderr: `fd: invalid size '${size}'\n` }
    : { exitCode: 0, stdout: expected, stderr: '' });
  let inspections = 0;
  assert.equal(evalSyncFd(args, '/work', path => {
    inspections++;
    return path === '/work' ? { type: 'directory', size: 0, children } : undefined;
  }), expected);
  if (expected === undefined) assert.equal(inspections, 0, 'invalid sizes must defer before filesystem traversal');
});
