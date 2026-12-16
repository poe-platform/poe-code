import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { csvgrepCommands } from '../../src/commands/csvgrep/index.js';

test('bundled csvgrep filters Python input codecs without changing files', async (t) => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  for (const [encoding, hex, match] of [
    ['utf-16', 'fffe6e0061006d0065000a00e9000a0078000a00', 'é'],
    ['cp1252', '6e616d650ae9800a780a', 'é€'],
    ['utf-8', '6e616d650ac3a90a780a', 'é'],
    ['latin1', '6e616d650ae90a780a', 'é'],
  ] as const) {
    const bytes = Uint8Array.from(Buffer.from(hex, 'hex'));
    await writeFuseFile(fs, '/input.csv', bytes);
    const result = await shell.exec(`csvgrep -e ${encoding} -c name -m '${match}' /input.csv`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `name\n${match}\n`);
    assert.equal(result.stderr, '');
    assert.deepEqual(await readFuseFile(fs, '/input.csv'), bytes);
  }
});
