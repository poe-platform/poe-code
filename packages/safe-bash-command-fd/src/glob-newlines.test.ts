import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createFdCommand, evalSyncFd, type SyncFdVfsNode } from './index.js';

const names = ['\na', 'a\n', 'a\nb', 'ab', 'ab\n', 'acb'];
const directory: SyncFdVfsNode = {
  type: 'directory', size: 0,
  children: names.map(name => ({ name, type: 'file', size: 0 })),
};

// fd 10.2.0 glob semantics: wildcards include newlines and match the whole name.
// NUL output preserves filename boundaries, including trailing newlines.
for (const [args, expected] of [
  [['-g', '*'], names],
  [['-g', '??'], ['\na', 'a\n', 'ab']],
  [['-g', '???'], ['a\nb', 'ab\n', 'acb']],
  [['-g', 'a?b'], ['a\nb', 'acb']],
  [['-g', 'a*b'], ['a\nb', 'ab', 'acb']],
  [['-i', '-g', 'A?B'], ['a\nb', 'acb']],
  [['-s', '-g', 'A?B'], []],
  [['-E', '*'], []],
  [['-E', 'a?b'], ['\na', 'a\n', 'ab', 'ab\n']],
  [['-E', 'a*b'], ['\na', 'a\n', 'ab\n']],
] as const) {
  for (const mode of ['sync', 'async'] as const) {
    test(`fd ${mode} newline globs: ${args.join(' ')}`, async t => {
      const commandArgs = ['-I', '-0', ...args];
      const output = expected.map(name => './' + name + '\0').join('');
      if (mode === 'sync') {
        assert.equal(evalSyncFd(commandArgs, '/work', path => path === '/work' ? directory : undefined, true), output);
        return;
      }
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await mkdirFusePath(fs, '/work');
      for (const name of names) await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
      let stdout = '', stderr = '';
      const result = await createFdCommand().execute({
        command: 'fd', args: commandArgs, cwd: '/work', env: {}, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.equal(stdout, output);
    });
  }
}
