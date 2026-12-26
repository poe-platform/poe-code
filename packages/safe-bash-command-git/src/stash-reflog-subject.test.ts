import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('stash %gs renders the reflog message separately from the commit subject', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.deepEqual([result.exitCode, result.stderr], [0, '']);
      return result.stdout;
    };
    await ok(['init', '-b', 'main']);
    await writeFuseFile(fs, '/repo/a', Buffer.from('base\n'));
    await ok(['add', 'a']);
    await ok(['commit', '-m', 'initial']);
    await writeFuseFile(fs, '/repo/a', Buffer.from('saved\n'));
    await ok(['stash', 'push', '-m', 'fifth beta']);
    const oid = await ok(['rev-parse', 'refs/stash']);
    const path = '/repo/.git/logs/refs/stash';
    const log = Buffer.from(await readFuseFile(fs, path)).toString();
    await writeFuseFile(fs, path, Buffer.from(`${log.slice(0, log.indexOf('\t'))}\tAction note café\n`));

    // Recorded native Git 2.56.1 results; only the commit ID is substituted.
    for (const [format, expected] of [
      ['%gs', 'Action note café\n'],
      ['%gd|%gs|%s', 'stash@{0}|Action note café|On main: fifth beta\n'],
      ['%H|%gs', `${oid.trim()}|Action note café\n`],
      ['%%gs|%gs%n', '%gs|Action note café\n\n'],
      ['format:%gs', 'Action note café'],
      ['tformat:%gs', 'Action note café\n'],
      ['%s', 'On main: fifth beta\n'],
      ['%gd', 'stash@{0}\n'],
      ['%H', oid],
    ]) {
      assert.equal(await ok(['stash', 'list', `--format=${format}`]), expected, format);
    }
  } finally {
    await fs.destroy();
  }
});
