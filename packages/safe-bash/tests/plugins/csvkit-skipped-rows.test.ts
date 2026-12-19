import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { Shell } from '../../src/shell/shell.js';
import { csvkitCommands } from '../../src/commands/csvkit/index.js';

test('bundled in2csv emits only the requested header after skipping all XLSX rows', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvkitCommands());
  t.after(() => shell.dispose());
  const input = readFileSync(new URL('../../../safe-bash-rust/tests/fixtures/skip-rows.xlsx', import.meta.url));
  await writeFuseFile(fs, '/input.xlsx', input);
  for (const [options, stdout] of [
    ['--skip-lines 3', '\n'],
    ['--sheet Values --skip-lines 999 --linenumbers --add-bom', '\ufeffline_number\n']
  ]) {
    const result = await shell.exec(`in2csv ${options} /input.xlsx`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, '');
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.xlsx')), input);
  }
});
