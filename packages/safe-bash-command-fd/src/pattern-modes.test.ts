import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile, type FuseFileSystem } from '@poe-code/safe-fs/runtime-core';
import { createFdCommand, evalSyncFd } from './index.js';

async function search(fs: FuseFileSystem, args: string[]) {
  let stdout = '', stderr = '', invocations = 0;
  const result = await createFdCommand().execute({
    command: 'fd', args, cwd: '/input', env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    async invoke() { invocations++; return { exitCode: 0 }; },
  });
  return { ...result, stdout, stderr, invocations };
}

for (const flags of [
  ['-g', '-F'], ['-F', '-g'],
  ['--glob', '--fixed-strings'], ['--fixed-strings', '--glob'],
  ['-g', '--fixed-strings'], ['--fixed-strings', '-g'],
  ['--glob', '-F'], ['-F', '--glob'], ['-gF'], ['-Fg'],
]) test(`reject conflicting pattern modes ${flags.join(' ')} before effects`, async t => {
  const core = createMemoryFuseFileSystem(); t.after(() => core.destroy());
  await mkdirFusePath(core, '/input');
  await writeFuseFile(core, '/input/a', new Uint8Array());
  let filesystemAccesses = 0;
  const fs = new Proxy(core, { get(target, key, receiver) {
    filesystemAccesses++;
    return Reflect.get(target, key, receiver);
  } });
  const result = await search(fs, ['-I', ...flags, 'a', '-x', 'inspect', '{}', ';']);
  assert.deepEqual(result, {
    exitCode: 2, stdout: '', stderr: 'fd: --glob and --fixed-strings cannot be combined\n', invocations: 0,
  });
  assert.equal(filesystemAccesses, 0);
});

test('glob and fixed-string modes retain their own matching behavior', async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  await mkdirFusePath(fs, '/input');
  for (const name of ['a.txt', 'a*.txt', 'b.txt']) await writeFuseFile(fs, '/input/' + name, new Uint8Array());
  for (const flag of ['-g', '--glob', '-F', '--fixed-strings']) {
    const stdout = flag === '-g' || flag === '--glob' ? 'a*.txt\na.txt\n' : 'a*.txt\n';
    assert.deepEqual(await search(fs, ['-I', flag, 'a*.txt']), { exitCode: 0, stdout, stderr: '', invocations: 0 });
  }
});

test('synchronous fd defers conflicting modes without inspecting the filesystem', () => {
  assert.equal(evalSyncFd(['-I', '-g', '-F', 'a'], '/input', () => {
    assert.fail('conflicting modes must not inspect filesystem nodes');
  }), undefined);
});
