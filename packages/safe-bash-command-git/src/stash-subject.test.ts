import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

// Subjects and default list output recorded from native Git 2.56.1.
for (const message of ['save', 'two words', 'résumé', undefined, '']) {
  test(`stash subject and list match native Git for message ${JSON.stringify(message)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, '/repo', { recursive: true });
      const run = runner(fs);
      const ok = async (args: string[]) => {
        const result = await run(args);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, '');
        return result.stdout;
      };
      const write = (text: string) => writeFuseFile(fs, '/repo/a', new TextEncoder().encode(text));
      await ok(['init', '-b', 'main']);
      await write('base\n');
      await ok(['add', 'a']);
      await ok(['commit', '-m', 'initial']);
      const head = await ok(['rev-parse', 'HEAD']);
      await write('saved\n');
      await ok(['stash', 'push', ...(message === undefined ? [] : ['-m', message])]);
      const subject = message ? `On main: ${message}` : `WIP on main: ${head.slice(0, 7)} initial`;
      const object = await ok(['cat-file', '-p', 'refs/stash']);
      assert.equal(object.slice(object.indexOf('\n\n') + 2).split('\n')[0], subject);
      assert.equal(await ok(['stash', 'list']), `stash@{0}: ${subject}\n`);
    } finally {
      await fs.destroy();
    }
  });
}
