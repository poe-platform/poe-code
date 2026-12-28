import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from 'node:assert/strict';
import test from 'node:test';
import { setup } from './helpers.js';
import { streamCommands } from '../../src/commands/streams.js';

test('wc reads NUL-delimited filenames from asynchronous stdin', async context => {
  const { fs, shell, commands } = setup();
  context.after(() => shell.dispose());
  for (const command of streamCommands()) commands.register(command);
  await writeFuseFile(fs, '/input', new TextEncoder().encode('one\ntwo\n'));
  const result = await shell.exec('wc -l --total=only --files0-from=-', {
    stdin: (async function* () { await Promise.resolve(); yield new TextEncoder().encode('/input\0'); })(),
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.trim(), '2');
  assert.equal(result.stderr, '');
});

test('wc rejects dash filenames from stdin and continues counting valid files', async context => {
  const { fs, shell, commands } = setup();
  context.after(() => shell.dispose());
  for (const command of streamCommands()) commands.register(command);
  await writeFuseFile(fs, '/a', new TextEncoder().encode('one\n'));
  await writeFuseFile(fs, '/b', new TextEncoder().encode('two\nthree\n'));
  for (const [command, stdin, stdout] of [
    ['wc -l --files0-from=-', '-\0', ''],
    ['wc -l --total=only --files0-from=-', '/a\0-\0/b\0', '3\n'],
  ] as const) {
    const result = await shell.exec(command, {
      stdin: (async function* () { await Promise.resolve(); yield new TextEncoder().encode(stdin); })(),
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "wc: when reading file names from stdin, no file name of '-' allowed\n");
  }
});
