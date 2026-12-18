import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, symlinkFusePath, writeFuseFile, type FuseFileSystem } from '@poe-code/safe-fs/runtime-core';
import { parseFdArguments } from './arguments.js';
import { createFdCommand } from './index.js';

for (const [alias, canonical, operands, stdout] of [
  ['--literal', '--fixed-strings', ['a.b'], 'a.b\n'],
  ['--dereference', '--follow', ['linked.txt'], 'link/linked.txt\n'],
  ['--maxdepth', '--max-depth', ['1'], 'a.b\naxb\nlink\nsub/\n'],
  ['--maxdepth=1', '--max-depth=1', [], 'a.b\naxb\nlink\nsub/\n'],
] as const) test(`fd ${alias} uses ${canonical} behavior`, async t => {
  const args = [alias, ...operands];
  const canonicalArgs = [canonical, ...operands];
  assert.deepEqual(parseFdArguments(args), parseFdArguments(canonicalArgs));
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, '/work/sub', { recursive: true });
  await mkdirFusePath(fs, '/target');
  for (const path of ['/work/a.b', '/work/axb', '/work/sub/nested.txt', '/target/linked.txt']) {
    await writeFuseFile(fs, path, new Uint8Array());
  }
  await symlinkFusePath(fs, '/target', '/work/link');
  const expected = { exitCode: 0, stdout, stderr: '' };
  assert.deepEqual(await run(fs, canonicalArgs), expected);
  assert.deepEqual(await run(fs, args), expected);
});

test('fd maxdepth retains canonical invalid-count errors and status 2', async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  for (const value of [undefined, '', '-1', '1.5', 'no', '9007199254740992']) {
    const args = value === undefined ? [] : [value];
    const canonical = await run(fs, ['--max-depth', ...args]);
    assert.equal(canonical.exitCode, 2);
    assert.equal(canonical.stdout, '');
    assert.deepEqual(await run(fs, ['--maxdepth', ...args]), canonical);
    if (value !== undefined) {
      assert.deepEqual(await run(fs, [`--maxdepth=${value}`]), await run(fs, [`--max-depth=${value}`]));
    }
  }
});

async function run(fs: FuseFileSystem, args: readonly string[]) {
  let stdout = '', stderr = '';
  const result = await createFdCommand().execute({
    command: 'fd', args, cwd: '/work', env: {}, fs,
    signal: new AbortController().signal, stdin: (async function*() {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}
