import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('published Git engine includes symbolic and detached HEAD before filtered refs', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/repo');
    const run = runner(fs);
    for (const args of [
      ['init', '-b', 'main'],
      ['config', 'user.name', 'Audit User'],
      ['config', 'user.email', 'audit@example.invalid'],
      ['commit', '--allow-empty', '-m', 'Commit subject'],
      ['tag', 'light'],
      ['tag', '-a', 'annotated', '-m', 'Tag subject'],
    ]) {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    const commit = new TextDecoder().decode(await readFuseFile(fs, '/repo/.git/refs/heads/main')).trim();
    const tag = new TextDecoder().decode(await readFuseFile(fs, '/repo/.git/refs/tags/annotated')).trim();
    const branch = `${commit} refs/heads/main\n`;
    const tags = `${tag} refs/tags/annotated\n${commit} refs/tags/light\n`;
    const peeled = `${tag} refs/tags/annotated\n${commit} refs/tags/annotated^{}\n${commit} refs/tags/light\n`;
    // Recorded native Git behavior, including HEAD bypassing name filters.
    for (const head of ['ref: refs/heads/main\n', `${commit}\n`]) {
      await writeFuseFile(fs, '/repo/.git/HEAD', new TextEncoder().encode(head));
      const cases: [string[], string][] = [
        [['--head'], `${commit} HEAD\n${branch}${tags}`],
        [['--head', '--heads'], `${commit} HEAD\n${branch}`],
        [['--head', '--tags'], `${commit} HEAD\n${tags}`],
        [['--head', '--hash'], `${commit}\n${commit}\n${tag}\n${commit}\n`],
        [['--head', '--dereference'], `${commit} HEAD\n${branch}${peeled}`],
        [['--head', 'absent'], `${commit} HEAD\n`],
        [['--head', '--quiet', 'absent'], ''],
        [['--verify', 'HEAD'], `${commit} HEAD\n`],
        [[], branch + tags],
        [['--tags', '-d'], peeled],
      ];
      for (const [args, expected] of cases) {
        const result = await run(['show-ref', ...args]);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, '');
        assert.equal(result.stdout, expected, args.join(' '));
      }
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/.git/HEAD')), head);
    }
  } finally {
    await fs.destroy();
  }
});
