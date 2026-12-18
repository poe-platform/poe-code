import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { astGrepCommands } from '../../src/commands/ast-grep/index.js';

test('bundled ast-grep filters project traversal and follows virtual links on request', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/project');
  const files = { '/project/.ignore': 'skip.ts\n', '/project/skip.ts': 'x', '/project/.hidden.ts': 'x', '/project/keep.ts': 'x', '/target.ts': 'x' };
  for (const [path, text] of Object.entries(files)) await writeFuseFile(fs, path, new TextEncoder().encode(text));
  await symlinkFusePath(fs, '/target.ts', '/project/link.ts');
  const shell = new Shell({ fs, cwd: '/project' }).use(astGrepCommands());
  try {
    const search = await shell.exec('ast-grep -p x');
    assert.equal(search.exitCode, 0, search.stderr);
    assert.equal(search.stdout, 'keep.ts:1:x\n');
    assert.equal(search.stderr, '');
    const update = await shell.exec('sg -p x -r y -U --follow --no-ignore hidden');
    assert.equal(update.exitCode, 0, update.stderr);
    assert.equal(update.stdout, '');
    assert.equal(update.stderr, 'Applied 3 changes\n');
    for (const path of ['/project/skip.ts', '/project/.hidden.ts', '/project/keep.ts', '/target.ts']) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), path.endsWith('/skip.ts') ? 'x' : 'y');
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
