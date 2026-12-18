import test from 'node:test';
import assert from 'node:assert/strict';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { astGrepCommands } from '../../src/commands/ast-grep/index.js';

test('published ast-grep suppresses named scan fixes and keeps other rules eligible', async () => {
  const fs = createMemoryFuseFileSystem();
  const source = '// ast-grep-ignore: log\nf(a);\nf(b);';
  const rule = { id: 'log', language: 'TS', rule: { pattern: 'f($X)' }, fix: 'g()' };
  await writeFuseFile(fs, '/a.ts', new TextEncoder().encode(source));
  await writeFuseFile(fs, '/rule.yml', new TextEncoder().encode(JSON.stringify(rule)));
  const shell = new Shell({ fs, cwd: '/' }).use(astGrepCommands());
  try {
    const result = await shell.exec('ast-grep scan -r rule.yml --json=compact -U a.ts');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).map(({text}: {text: string}) => text), ['f(b)']);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/a.ts')), '// ast-grep-ignore: log\nf(a);\ng();');
    await writeFuseFile(fs, '/rule.yml', new TextEncoder().encode(JSON.stringify({ ...rule, id: 'other' })));
    const other = await shell.exec('sg scan -r rule.yml --json=compact a.ts');
    assert.equal(other.exitCode, 0, other.stderr);
    assert.deepEqual(JSON.parse(other.stdout).map(({ruleId, text}: {ruleId: string; text: string}) =>
      ({ruleId, text})), [{ruleId: 'other', text: 'f(a)'}]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
