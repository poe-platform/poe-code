import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createFdCommand, evalSyncFd, type SyncFdVfsNode } from './index.js';

// fd v10.2.0 trims every leading dot and requires a character before the suffix dot.
for (const [extensions, expected] of [
  [['txt'], 'a.txt\n'],
  [['.txt'], 'a.txt\n'],
  [['..txt'], 'a.txt\n'],
  [['...TXT'], 'a.txt\n'],
  [['txt', '.txt', '..txt'], 'a.txt\n'],
  [['..txt', '..js'], 'a.js\na.txt\n'],
  [['İ'], 'a.İ\n'],
] as const) {
  for (const sync of [false, true]) test(`extension operands ${extensions.join(', ')} (${sync ? 'sync' : 'async'})`, async t => {
    const names = ['a.txt', 'a.js', '.txt', 'a.İ'];
    const args = ['-I', '-H', ...extensions.flatMap(extension => ['-e', extension])];
    if (sync) {
      const directory: SyncFdVfsNode = { type: 'directory', size: 0,
        children: names.map(name => ({ name, type: 'file', size: 0 })) };
      assert.equal(evalSyncFd(args, '/work', path => path === '/work' ? directory : undefined), expected);
      return;
    }
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, '/work');
    for (const name of names) await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
    let stdout = '', stderr = '';
    const result = await createFdCommand().execute({
      command: 'fd', args, cwd: '/work', env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: '' });
  });
}
