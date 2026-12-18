import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { astGrepCommands } from '../../src/commands/ast-grep/index.js';

test('bundled ast-grep prunes excluded directories in searches and updates', async () => {
  const fs = createMemoryFuseFileSystem();
  for (const directory of ['/skip', '/keep']) {
    await mkdirFusePath(fs, directory);
    await writeFuseFile(fs, `${directory}/a.ts`, new TextEncoder().encode('x'));
  }
  const shell = new Shell({ fs, cwd: '/' }).use(astGrepCommands());
  try {
    const search = await shell.exec("ast-grep -p x --globs '!skip' --json=stream");
    assert.equal(search.exitCode, 0, search.stderr);
    assert.deepEqual(search.stdout.trim().split('\n').map(line => JSON.parse(line).file), ['keep/a.ts']);
    const update = await shell.exec("sg -p x -r y -U --globs '!skip'");
    assert.equal(update.exitCode, 0, update.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/skip/a.ts')), 'x');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/keep/a.ts')), 'y');
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
