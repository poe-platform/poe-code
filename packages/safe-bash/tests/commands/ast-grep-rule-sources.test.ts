import test from 'node:test';
import assert from 'node:assert/strict';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { astGrepCommands } from '../../src/commands/ast-grep/index.js';

test('bundled ast-grep rejects conflicting rule sources without updating files', async () => {
  const fs = createMemoryFuseFileSystem();
  const yaml = 'id: inline\nlanguage: TS\nrule: {pattern: x}\nfix: y';
  await writeFuseFile(fs, '/rules.yml', new TextEncoder().encode(yaml));
  await writeFuseFile(fs, '/a.ts', new TextEncoder().encode('x;'));
  const shell = new Shell({ fs, cwd: '/' }).use(astGrepCommands());
  try {
    for (const command of ['ast-grep', 'sg']) {
      const rejected = await shell.exec(`${command} scan -r rules.yml --inline-rules '${yaml}' -U a.ts`);
      assert.equal(rejected.exitCode, 2);
      assert.equal(rejected.stdout, '');
      assert.equal(rejected.stderr, `${command}: --rule cannot be combined with --inline-rules\n`);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/a.ts')), 'x;');
    }
    const accepted = await shell.exec('ast-grep scan --rule rules.yml -U --json=stream a.ts');
    assert.equal(accepted.exitCode, 0, accepted.stderr);
    assert.equal(accepted.stderr, '');
    assert.equal(JSON.parse(accepted.stdout).replacement, 'y');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/a.ts')), 'y;');
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
