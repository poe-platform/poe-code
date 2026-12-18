import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { astGrepCommands } from '../../src/commands/ast-grep/index.js';

test('bundled ast-grep validates context counts through the shell', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/a.ts', new TextEncoder().encode('// before\nf(a);\n// after'));
  const shell = new Shell({ fs, cwd: '/' }).use(astGrepCommands());
  try {
    const invalid = await shell.exec("ast-grep -p 'f($X)' -C 0x10 a.ts");
    assert.equal(invalid.exitCode, 2);
    assert.equal(invalid.stdout, '');
    assert.equal(invalid.stderr, 'ast-grep: invalid context count\n');
    const valid = await shell.exec("sg -p 'f($X)' --json=compact --context=65535 a.ts");
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.equal(valid.stderr, '');
    assert.equal(JSON.parse(valid.stdout)[0].lines, '// before\nf(a);\n// after');
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
