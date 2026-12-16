import assert from 'node:assert/strict';
import test from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { Shell } from '../../src/shell/shell.js';
import { csvkitCommands, pythonCodecs } from '../../src/commands/csvkit/index.js';

test('bundled csvkit decodes Python codecs and preserves encoded output through redirection', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvkitCommands());
  t.after(() => shell.dispose());
  const input = Uint8Array.from(Buffer.from('96bc914f0a93fa967b0a', 'hex'));
  await writeFuseFile(fs, '/japanese.csv', input);
  const result = await shell.exec('csvcut -e shift_jis /japanese.csv');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '名前\n日本\n');
  assert.equal(result.stderr, '');
  assert.deepEqual(await readFuseFile(fs, '/japanese.csv'), input);

  await writeFuseFile(fs, '/utf8.csv', new TextEncoder().encode('name\ncafé\n'));
  const encoded = await shell.exec('PYTHONIOENCODING=cp1252 csvcut -e utf-8 /utf8.csv > /encoded.csv');
  assert.equal(encoded.exitCode, 0, encoded.stderr);
  assert.equal(encoded.stdout, '');
  assert.equal(encoded.stderr, '');
  assert.deepEqual(await readFuseFile(fs, '/encoded.csv'), Uint8Array.from(Buffer.from('6e616d650a636166e90a', 'hex')));

  const escapes = pythonCodecs.find(codec => codec.names.includes('unicode-escape'))!;
  assert.equal(await escapes.decode(new TextEncoder().encode('name\n\\q\n'), 'unicode-escape', new AbortController().signal), 'name\n\\q\n');
});
