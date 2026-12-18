import test from 'node:test';
import assert from 'node:assert/strict';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { astGrepCommands } from '../../src/commands/ast-grep/index.js';

test('bundled ast-grep preserves native JSON, diff previews and update output', async () => {
  const fs = createMemoryFuseFileSystem();
  const source = '// before\nf(a);\n// after\n';
  await writeFuseFile(fs, '/a.ts', new TextEncoder().encode(source));
  const shell = new Shell({ fs, cwd: '/' }).use(astGrepCommands());
  try {
    const json = await shell.exec("sg -p 'f($X)' -r 'g($X)' --json=compact -C 1 a.ts");
    assert.equal(json.exitCode, 0, json.stderr);
    assert.equal(json.stderr, '');
    assert.deepEqual(JSON.parse(json.stdout), [{
      text: 'f(a)',
      range: { byteOffset: { start: 10, end: 14 }, start: { line: 1, column: 0 }, end: { line: 1, column: 4 } },
      file: 'a.ts', lines: '// before\nf(a);\n// after',
      charCount: { leading: 10, trailing: 10 }, language: 'TypeScript',
      metaVariables: { single: { X: {
        text: 'a', range: { byteOffset: { start: 12, end: 13 }, start: { line: 1, column: 2 }, end: { line: 1, column: 3 } }
      } }, multi: {}, transformed: {} },
      replacement: 'g(a)', replacementOffsets: { start: 10, end: 14 }
    }]);
    const preview = await shell.exec("ast-grep -p 'f($X)' -r 'g($X)' a.ts");
    assert.equal(preview.exitCode, 0, preview.stderr);
    assert.equal(preview.stderr, '');
    assert.equal(preview.stdout, 'a.ts\n@@ -0,3 +0,3 @@\n1 1│ // before\n2  │-f(a);\n  2│+g(a);\n3 3│ // after\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/a.ts')), source);
    const updated = await shell.exec("sg -p 'f($X)' -r 'g($X)' -U a.ts");
    assert.equal(updated.exitCode, 0);
    assert.equal(updated.stdout, '');
    assert.equal(updated.stderr, 'Applied 1 changes\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/a.ts')), '// before\ng(a);\n// after\n');
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
