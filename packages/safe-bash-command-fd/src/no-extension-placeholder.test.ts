import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createFdCommand, formatFdPath } from './index.js';

const cases = [
  ['./a.txt', 'a'],
  ['./a', 'a'],
  ['sub/a.txt', 'sub/a'],
  ['.hidden', '.hidden'],
  ['./.hidden', '.hidden'],
  ['../a.txt', '../a'],
  ['/work/a.txt', '/work/a'],
] as const;

for (const separator of ['/', '::']) test(`no-extension placeholders strip only the current-directory prefix (${separator})`, () => {
  for (const [path, withoutExtension] of cases) {
    assert.equal(formatFdPath('literal/{{.}}/{.}|{{}}/{}', path, separator),
      `literal/{.}/${withoutExtension.replaceAll('/', separator)}|{}/${path.replaceAll('/', separator)}`, path);
  }
});

for (const mode of ['-x', '-X']) test(`${mode} normalizes no-extension placeholders and preserves ordinary paths`, async () => {
  for (const [path, withoutExtension] of cases.slice(0, 4)) {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/work/sub', { recursive: true });
    await writeFuseFile(fs, `/work/${path}`, new Uint8Array());
    for (const separator of ['/', '::']) for (const placeholder of ['{.}', '{}']) {
      const calls: string[][] = [];
      let stderr = '';
      const result = await createFdCommand().execute({
        command: 'fd', args: ['-I', '-H', '-t', 'f', '--path-separator', separator,
          '', path.startsWith('sub/') ? 'sub' : '.', mode, 'inspect', `literal/{{.}}/{{}}/${placeholder}`],
        cwd: '/work', env: {}, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() { assert.fail('execution should not print paths'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        async invoke(command, args) { calls.push([command, ...args]); return { exitCode: 0 }; },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      const expected = placeholder === '{.}' ? withoutExtension : path === '.hidden' ? './.hidden' : path;
      assert.deepEqual(calls, [['inspect', `literal/{.}/{}/${expected.replaceAll('/', separator)}`]], `${path} ${placeholder}`);
    }
  }
});
