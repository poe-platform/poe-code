import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { astGrepCommands } from '../../src/commands/ast-grep/index.js';

test('bundled ast-grep includes JSON context without moving the match range', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/a.ts', new TextEncoder().encode('// before\nf(a);\n// after\n'));
  const shell = new Shell({ fs, cwd: '/' }).use(astGrepCommands());
  try {
    const result = await shell.exec("sg -p 'f($X)' --json=compact -C 1 a.ts");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    const rows = JSON.parse(result.stdout);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].lines, '// before\nf(a);\n// after');
    assert.deepEqual(rows[0].range, {
      byteOffset: { start: 10, end: 14 },
      start: { line: 1, column: 0 }, end: { line: 1, column: 4 }
    });
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
