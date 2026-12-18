import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { astGrepCommands } from '../../src/commands/ast-grep/index.js';

test('bundled ast-grep rejects conflicting context and keeps directional context', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/a.ts', new TextEncoder().encode('// before\nx;\n// after\n'));
  const shell = new Shell({ fs, cwd: '/' }).use(astGrepCommands());
  try {
    for (const command of ['ast-grep', 'sg']) {
      const rejected = await shell.exec(`${command} -p x -C 1 -A 2 a.ts`);
      assert.equal(rejected.exitCode, 2);
      assert.equal(rejected.stdout, '');
      assert.equal(rejected.stderr, `${command}: --context cannot be combined with --after or --before\n`);
    }
    const accepted = await shell.exec('ast-grep -p x -B 1 -A 1 a.ts');
    assert.equal(accepted.exitCode, 0, accepted.stderr);
    assert.equal(accepted.stdout, 'a.ts-1-// before\na.ts:2:x;\na.ts-3-// after\n');
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
