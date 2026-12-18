import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { Shell, createMemoryFuseFileSystem } from '../../src/index.js';
import { fileCommands } from '../../src/commands/file/index.js';

test('bundled file requires the main Office part and preserves input bytes', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(fileCommands());
  t.after(() => shell.dispose());
  const entries = ['xl/notes.txt', 'word/document.xml'].map(name => {
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(name.length, 26);
    return Buffer.concat([header, Buffer.from(name)]);
  });
  for (const [bytes, mime] of [
    [entries[0]!, 'application/zip'],
    [Buffer.concat(entries), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ] as const) {
    await writeFuseFile(fs, '/report.xlsx', bytes);
    const result = await shell.exec('file -bi /report.xlsx > /type');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    assert.equal(Buffer.from(await readFuseFile(fs, '/type')).toString(), `${mime}; charset=binary\n`);
    assert.deepEqual(await readFuseFile(fs, '/report.xlsx'), new Uint8Array(bytes));
  }
});
