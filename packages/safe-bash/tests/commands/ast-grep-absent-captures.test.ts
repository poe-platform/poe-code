import test from 'node:test';
import assert from 'node:assert/strict';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { astGrepCommands } from '../../src/commands/ast-grep/index.js';

test('bundled ast-grep omits absent run captures in JSON and file updates', async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: '/' }).use(astGrepCommands());
  try {
    const json = await shell.exec("ast-grep --stdin -l ts -p x -r '$B' --json=stream", { stdin: 'x' });
    assert.equal(json.exitCode, 0, json.stderr);
    assert.equal(JSON.parse(json.stdout).replacement, '');
    await writeFuseFile(fs, '/a.ts', new TextEncoder().encode('/* keep */ x;'));
    const updated = await shell.exec("sg -p x -r '$$$B' -U a.ts");
    assert.equal(updated.exitCode, 0, updated.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/a.ts')), '/* keep */ ;');
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
