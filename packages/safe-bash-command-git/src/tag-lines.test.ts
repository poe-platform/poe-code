import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

// Recorded with native Git 2.56.1 (LC_ALL=C, TZ=UTC).
for (const [args, expected] of [
  [[], 'light\nv1\n'],
  [['-n'], 'light           initial subject\nv1              Version one\n'],
  [['-n1'], 'light           initial subject\nv1              Version one\n'],
  [['-n1', 'light'], 'light           initial subject\n'],
  [['-n0', 'v1'], 'v1\n'],
  [['-n2', 'v1'], 'v1              Version one\n    \n'],
  [['-n3'], 'light           initial subject\n    \n    Commit details\nv1              Version one\n    \n    Details line one\n'],
  [['-n5'], 'light           initial subject\n    \n    Commit details\n    Last commit line\nv1              Version one\n    \n    Details line one\n    Details line two\n'],
  [['-n3', '-n1', 'light'], 'light           initial subject\n'],
  [['-n1', '-n0'], 'light\nv1\n'],
] as const) {
  test(`tag ${args.join(' ')} matches native Git annotation lines`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs);
    for (const setup of [
      ['init', '-b', 'main'],
      ['config', 'user.name', 'Audit'],
      ['config', 'user.email', 'audit@example.invalid'],
      ['commit', '--allow-empty', '-q', '-m', 'initial subject\n\nCommit details\nLast commit line'],
      ['tag', 'light'],
      ['tag', '-a', 'v1', '-m', 'Version one\n\nDetails line one\nDetails line two'],
    ]) {
      const result = await run(setup);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
    }
    const result = await run(['tag', ...args]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, expected);
  });
}
