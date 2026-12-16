import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/shell.js';
import { nodeCommands } from '../../src/commands/node/index.js';

test('bundled Node reads and executes artifact scripts through the shell', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(nodeCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const command = 'node /mark_artifact_operation_started.mjs --operation-kind create --expected-output-count 1 --output-format pdf';
  const missing = await shell.exec(command);
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stdout, '');
  assert.ok(missing.stderr.includes('ENOENT'), missing.stderr);
  await writeFuseFile(fs, '/mark_artifact_operation_started.mjs', new TextEncoder().encode(`
    import { writeFileSync } from 'node:fs';
    writeFileSync('/result', 'saved');
    console.log('executed');
    console.error('diagnostic');
    process.exitCode = 7;
  `));
  const executed = await shell.exec(command);
  assert.equal(executed.exitCode, 7, executed.stderr);
  assert.equal(executed.stdout, 'executed\n');
  assert.equal(executed.stderr, 'diagnostic\n');
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/result')), 'saved');
});
