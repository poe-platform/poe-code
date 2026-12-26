import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('stash list filters commit identities before skip and count without renumbering', async () => {
  // Commit objects, reflog and expected results recorded with native Git 2.56.1.
  const files = JSON.parse(readFileSync(new URL('../tests/fixtures/stash-identities.json', import.meta.url), 'utf8')) as Record<string, string>;
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [name, bytes] of Object.entries(files)) {
      await mkdirFusePath(fs, dirname(`/repo/${name}`), { recursive: true });
      await writeFuseFile(fs, `/repo/${name}`, Buffer.from(bytes, 'base64'));
    }
    const run = runner(fs);
    for (const [options, stdout] of [
      [[], 'stash@{0}\nstash@{1}\nstash@{2}\nstash@{3}\nstash@{4}\n'],
      [['--author=Audit A'], 'stash@{0}\nstash@{2}\nstash@{4}\n'],
      [['--author=Nobody'], ''],
      [['--committer=Audit B'], 'stash@{1}\nstash@{3}\n'],
      [['--author=Audit A', '--skip=1', '-1'], 'stash@{2}\n'],
      [['--committer', 'Audit B', '--skip=1', '--max-count=1'], 'stash@{3}\n'],
      [['--author=Audit A', '--committer=Audit B'], ''],
    ] as const) {
      assert.deepEqual(await run(['stash', 'list', '--format=%gd', ...options]), {
        exitCode: 0, stdout, stderr: '',
      }, options.join(' '));
    }
    assert.deepEqual(await run(['stash', 'list', '--author=Audit B', '--skip=1', '-1']), {
      exitCode: 0, stdout: 'stash@{3}: On main: second beta\n', stderr: '',
    });
    for (const [name, bytes] of Object.entries(files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, `/repo/${name}`)), Buffer.from(bytes, 'base64'));
    }
  } finally {
    await fs.destroy();
  }
});
