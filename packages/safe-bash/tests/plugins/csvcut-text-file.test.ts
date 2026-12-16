import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell, agentCommands, createMemoryFuseFileSystem } from '../../src/index.js';
import { evalSyncCsvcut } from '../../src/commands/csvcut/index.js';

const encoder = new TextEncoder();
test('csvcut synchronous named-file projection applies universal newlines', () => {
  const input = encoder.encode('a\r\n"x\r\ny"\r\n');
  assert.equal(evalSyncCsvcut(undefined, ['/input'], () => input), 'a\n"x\ny"\n');
  assert.equal(evalSyncCsvcut(input, []), 'a\n"x\n\ny"\n');
});

test('csvcut named files normalize text and preserve the virtual file', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(agentCommands());
  t.after(() => shell.dispose());
  for (const input of ['a\r\n"x\r\ny"\r\n', 'a\0\r\n"x\r\ny"\r\n']) {
    const bytes = encoder.encode(input);
    await writeFuseFile(fs, '/input', bytes);
    const result = await shell.exec('csvcut /input');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, 'a\n"x\ny"\n');
    assert.equal(result.stderr, '');
    assert.deepEqual(await readFuseFile(fs, '/input'), bytes);
  }
});
