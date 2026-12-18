import test from 'node:test';
import assert from 'node:assert/strict';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { astGrepCommands } from '../../src/commands/ast-grep/index.js';

test('bundled ast-grep budgets JSON and rewritten file bytes before updating', async () => {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode('f(é);');
  const command = "sg -p 'f($A)' -r '$A$A' --json=compact -U a.ts";
  let shell = new Shell({ fs, cwd: '/' }).use(astGrepCommands());
  try {
    await writeFuseFile(fs, '/a.ts', source);
    const accepted = await shell.exec(command);
    assert.equal(accepted.exitCode, 0, accepted.stderr);
    const updated = await readFuseFile(fs, '/a.ts');
    assert.equal(new TextDecoder().decode(updated), 'éé;');
    const maxOutputBytes = new TextEncoder().encode(accepted.stdout).length + updated.length - 1;
    await shell.dispose();
    shell = new Shell({ fs, cwd: '/' }).use(astGrepCommands({ maxOutputBytes }));
    await writeFuseFile(fs, '/a.ts', source);
    const rejected = await shell.exec(command);
    assert.equal(rejected.exitCode, 2);
    assert.equal(rejected.stderr, 'sg: output byte limit exceeded\n');
    assert.deepEqual(await readFuseFile(fs, '/a.ts'), source);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
