import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { astGrepCommands } from '../../src/commands/ast-grep/index.js';

test('bundled ast-grep honors ordered globs through the shell', async () => {
  const fs = createMemoryFuseFileSystem();
  for (const path of ['/a.ts', '/b.ts', '/other.js']) {
    await writeFuseFile(fs, path, new TextEncoder().encode('x'));
  }
  const shell = new Shell({ fs, cwd: '/' }).use(astGrepCommands());
  try {
    const included = await shell.exec("ast-grep -p x --globs '!*.ts' --globs a.ts");
    assert.equal(included.exitCode, 0, included.stderr);
    assert.equal(included.stdout, 'a.ts:1:x\n');
    assert.equal(included.stderr, '');
    const excluded = await shell.exec("sg -p x --globs a.ts --globs '!*.ts'");
    assert.equal(excluded.exitCode, 1, excluded.stderr);
    assert.equal(excluded.stdout, '');
    assert.equal(excluded.stderr, '');
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
