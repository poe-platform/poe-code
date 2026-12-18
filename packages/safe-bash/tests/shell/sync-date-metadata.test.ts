import { setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from 'node:assert/strict';
import test from 'node:test';
import { setup } from './helpers.js';
import { basicCommands } from '../../src/commands/basic.js';
import { streamCommands } from '../../src/commands/streams.js';
import { createTimeEnvCommands } from '../../src/commands/time-env/index.js';

for (const source of ['date -u -r /stamp +%s | cat', 'value=$(date -u -r /stamp +%s); echo "$value"', 'for ((i=0;i<2;i++)); do date -u -r /stamp +%s; done']) {
  test(`sync date uses canonical file metadata: ${source}`, async context => {
    const {fs,shell,commands} = setup();
    context.after(() => shell.dispose());
    for (const command of [...basicCommands(),...streamCommands(),...createTimeEnvCommands()]) commands.register(command);
    await writeFuseFile(fs, '/stamp', new Uint8Array());
    await setattrFusePath(fs, '/stamp', {atimeNs:BigInt(123)*1000000n,mtimeNs:BigInt(1704067200000)*1000000n});
    const result = await shell.exec(source);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stderr,'');
    assert.equal(result.stdout,source.startsWith('for ') ? '1704067200\n1704067200\n' : '1704067200\n');
  });
}


for (const source of [
  'date -uj -r 1700000000 -v+1d +%F | cat',
  'value=$(date -uj -r 1700000000 -v+1d +%F); echo "$value"',
  'for ((i=0;i<2;i++)); do date -uj -r 1700000000 -v+1d +%F; done',
]) {
  test(`BSD date survives shell evaluation: ${source}`, async context => {
    const {shell,commands} = setup();
    context.after(() => shell.dispose());
    for (const command of [...basicCommands(),...streamCommands(),...createTimeEnvCommands()]) commands.register(command);
    const result = await shell.exec(source);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stderr,'');
    assert.equal(result.stdout,source.startsWith('for ') ? '2023-11-15\n2023-11-15\n' : '2023-11-15\n');
  });
}

test('bundled BSD date supports named adjustments and formatted input through shell evaluation', async context => {
  const {shell,commands} = setup();
  context.after(() => shell.dispose());
  for (const command of [...basicCommands(),...createTimeEnvCommands()]) commands.register(command);
  for (const [source, expected] of [
    ['date -u -d 2024-06-19 -v+mon +%F', '2024-06-24\n'],
    ['value=$(date -uj -f "%d/%m/%Y" 29/02/2024 -vJanuary +%F); echo "$value"', '2024-01-29\n'],
  ] as const) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, expected);
  }
  const invalid = await shell.exec('date -uj -f %F invalid +%F');
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, '');
  assert.notEqual(invalid.stderr, '');
});

test('bundled date preserves a DST fold instant through zero adjustments and substitution', async context => {
  const {shell,commands} = setup();
  context.after(() => shell.dispose());
  for (const command of [...basicCommands(),...createTimeEnvCommands()]) commands.register(command);
  const result = await shell.exec(`
    TZ=EST5EDT,M3.2.0,M11.1.0 date -d @1730615400.123456789 -v+0w '+%s.%N %z'
    value=$(TZ=EST5EDT,M3.2.0,M11.1.0 date -d @1730615400.123456789 -v-0d '+%s.%N %z')
    echo "$value"
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, '1730615400.123456789 -0500\n1730615400.123456789 -0500\n');
});
