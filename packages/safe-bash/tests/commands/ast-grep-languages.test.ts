import test from 'node:test';
import assert from 'node:assert/strict';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { astGrepCommands } from '../../src/commands/ast-grep/index.js';
import { findMatches, parseCode } from '../../src/ts-ast.js';

test('published ast-grep and SDK search new languages alongside TypeScript', async () => {
  const fs = createMemoryFuseFileSystem();
  const files = {'/a.py': 'print(value)\n', '/b.rs': 'fn main() { print(value); }\n', '/c.ts': 'print(value);\n'};
  for (const [file, source] of Object.entries(files)) {
    await writeFuseFile(fs, file, new TextEncoder().encode(source));
  }
  const shell = new Shell({fs, cwd: '/'}).use(astGrepCommands());
  try {
    const result = await shell.exec("sg -p 'print($X)' -r 'changed($X)' -U --json=compact");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.deepEqual(JSON.parse(result.stdout).map((row: {file: string}) => row.file), ['a.py', 'b.rs', 'c.ts']);
    for (const [file, source] of Object.entries(files)) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, file)), source.replace('print', 'changed'));
    }
    const missing = await shell.exec("ast-grep -l python -p 'missing($X)' --stdin --json=compact", {stdin: 'print(value)'});
    assert.equal(missing.exitCode, 1, missing.stderr);
    assert.equal(missing.stdout, '[]\n');
    assert.equal(findMatches(parseCode('print(value)', 'python'), 'print($X)')[0]?.captures.X?.text, 'value');
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
