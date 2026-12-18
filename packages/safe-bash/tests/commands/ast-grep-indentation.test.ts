import test from 'node:test';
import assert from 'node:assert/strict';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { astGrepCommands } from '../../src/commands/ast-grep/index.js';

test('published ast-grep preserves multiline indentation through the shell', async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: '/' }).use(astGrepCommands());
  try {
    await writeFuseFile(fs, '/a.ts', new TextEncoder().encode('if (ok) {\n  foo();\n}\n'));
    const result = await shell.exec("sg -p 'foo()' -r 'bar(\n  1\n)' --json=compact -U a.ts");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(JSON.parse(result.stdout)[0].replacement, 'bar(\n    1\n  )');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/a.ts')), 'if (ok) {\n  bar(\n    1\n  );\n}\n');
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
