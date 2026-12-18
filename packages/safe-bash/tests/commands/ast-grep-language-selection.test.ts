import test from 'node:test';
import assert from 'node:assert/strict';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { astGrepCommands } from '../../src/commands/ast-grep/index.js';

test('bundled ast-grep selects source files before reading or rewriting with --lang', async () => {
  const fs = createMemoryFuseFileSystem();
  const files = { '/a.ts': 'x', '/notes.txt': 'x', '/other.py': 'x' };
  for (const [path, source] of Object.entries(files)) {
    await writeFuseFile(fs, path, new TextEncoder().encode(source));
  }
  await writeFuseFile(fs, '/binary.bin', new Uint8Array([0xff, 0xff]));
  const shell = new Shell({ fs, cwd: '/' }).use(astGrepCommands({ maxInputBytes: 1, maxFiles: 1 }));
  try {
    const result = await shell.exec('sg -l ts -p x -r y -U .');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'Applied 1 changes\n');
    for (const [path, source] of Object.entries(files)) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), path === '/a.ts' ? 'y' : source);
    }
    assert.deepEqual(await readFuseFile(fs, '/binary.bin'), new Uint8Array([0xff, 0xff]));
    const stdin = await shell.exec("ast-grep --stdin -l ts -p x", { stdin: "x" });
    assert.equal(stdin.exitCode, 0, stdin.stderr);
    assert.equal(stdin.stdout, 'STDIN:1:x\n');
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
