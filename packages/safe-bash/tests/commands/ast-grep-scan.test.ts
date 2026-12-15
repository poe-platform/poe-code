import test from 'node:test';
import assert from 'node:assert/strict';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { astGrepCommands } from '../../src/commands/ast-grep/index.js';

test('bundled ast-grep scans report diagnostics and apply only enabled fixes', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/a.ts', new TextEncoder().encode('f(a);'));
  await writeFuseFile(fs, '/rules.yml', new TextEncoder().encode(JSON.stringify([
    {id: 'disabled', language: 'TypeScript', severity: 'off', rule: {pattern: 'f($X)'}, fix: 'wrong($X)'},
    {id: 'call', language: 'TypeScript', severity: 'error', rule: {pattern: 'f($X)'},
      fix: 'g($X)', message: 'Replace $X', note: 'Keep $X literal'}
  ])));
  const shell = new Shell({fs, cwd: '/'}).use(astGrepCommands());
  try {
    const diagnostic = await shell.exec('ast-grep scan -r rules.yml --json=compact a.ts');
    assert.equal(diagnostic.exitCode, 1, diagnostic.stderr);
    assert.deepEqual(JSON.parse(diagnostic.stdout).map(({ruleId, message, severity, note}: Record<string, string>) =>
      ({ruleId, message, severity, note})), [
      {ruleId: 'call', message: 'Replace a', severity: 'error', note: 'Keep $X literal'}
    ]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/a.ts')), 'f(a);');
    const update = await shell.exec('sg scan -r rules.yml --json=compact -U a.ts');
    assert.equal(update.exitCode, 0, update.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/a.ts')), 'g(a);');
    const clean = await shell.exec('ast-grep scan -r rules.yml --json=compact a.ts');
    assert.equal(clean.exitCode, 0, clean.stderr);
    assert.equal(clean.stdout, '[]\n');
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
