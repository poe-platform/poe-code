import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

// Selected sets and patch bytes recorded from native Git on these four ASCII files.
const cases: [string[], string[]][] = [
  [['a.txt'], ['a.txt']],
  [['sub'], ['sub/c.txt', 'sub/d.md']],
  [['*.txt'], ['a.txt', 'sub/c.txt']],
  [['sub/*.txt'], ['sub/c.txt']],
  [['**/*.txt'], ['sub/c.txt']],
  [[':(glob)*.txt'], ['a.txt']],
  [[':(glob)**/*.txt'], ['a.txt', 'sub/c.txt']],
  [[':(literal)a.txt'], ['a.txt']],
  [[':(exclude)a.txt'], ['b.md', 'sub/c.txt', 'sub/d.md']],
  [['*.txt', ':(exclude)sub'], ['a.txt']],
  [[':(exclude)sub', '*.txt'], ['a.txt']],
  [['missing*'], []],
  [[':(literal)*.txt'], []],
];

for (const comparison of [[], ['--cached'], ['HEAD'], ['HEAD~', 'HEAD']]) {
  test(`diff pathspecs select matching changes: ${comparison.join(' ') || 'worktree'}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo/sub', { recursive: true });
    const run = runner(fs);
    for (const args of [['init'], ['config', 'user.name', 'Test'], ['config', 'user.email', 'test@example.com']]) {
      assert.equal((await run(args)).exitCode, 0);
    }
    const paths = ['a.txt', 'b.md', 'sub/c.txt', 'sub/d.md'];
    for (const path of paths) await writeFuseFile(fs, `/repo/${path}`, new TextEncoder().encode('old\n'));
    assert.equal((await run(['add', '.'])).exitCode, 0);
    assert.equal((await run(['commit', '-m', 'base'])).exitCode, 0);
    for (const path of paths) await writeFuseFile(fs, `/repo/${path}`, new TextEncoder().encode('new\n'));
    if (comparison[0] === '--cached' || comparison.length === 2) assert.equal((await run(['add', '.'])).exitCode, 0);
    if (comparison.length === 2) assert.equal((await run(['commit', '-m', 'changed'])).exitCode, 0);
    for (const [pathspecs, selected] of cases) {
      for (const mode of ['--name-only', '--quiet', '--exit-code']) {
        const args = ['diff', ...comparison, mode, '--', ...pathspecs];
        const stdout = mode === '--quiet' ? '' : mode === '--name-only'
          ? selected.map(path => `${path}\n`).join('')
          : selected.map(path => `diff --git a/${path} b/${path}\nindex 3367afd..3e75765 100644\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`).join('');
        assert.deepEqual(await run(args), {
          exitCode: mode !== '--name-only' && selected.length > 0 ? 1 : 0,
          stdout,
          stderr: '',
        }, args.join(' '));
      }
    }
  });
}
