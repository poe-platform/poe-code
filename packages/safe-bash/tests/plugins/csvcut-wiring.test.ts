import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from 'node:assert/strict';
import test from 'node:test';
import { Shell, agentCommands, createMemoryFuseFileSystem } from '../../src/index.js';
import { csvcutCommands } from '../../src/commands/csvcut/index.js';

test('csvcut is installed by default and collision preflight preserves registration', async (t) => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs: fs }).use(agentCommands());
  t.after(() => shell.dispose()); await shell.exec('true');
  assert.equal(shell.commands.has('csvcut'), true);
  const before = shell.commands.list();
  const host = { commands: shell.commands, use() { throw new Error('Unexpected middleware'); }, registerFileSystem() { throw new Error('Unexpected filesystem'); } };
  assert.throws(() => csvcutCommands().setup(host), { message: 'Command already registered: csvcut' });
  assert.deepEqual(shell.commands.list(), before);
  shell.use(csvcutCommands({ replace: true }));
  const result = await shell.exec("printf 'a,b\\nx,y\\n' | csvcut -c2");
  assert.equal(result.exitCode, 0); assert.equal(result.stdout, 'b\ny\n'); assert.equal(result.stderr, '');
});
test('csvcut pipelines, redirects and byte argv use canonical contracts with no network', async (t) => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs: fs }).use(agentCommands()).use(csvcutCommands({ replace: true }));
  t.after(() => shell.dispose());
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('network forbidden'); });
  await writeFuseFile(fs, '/-input', new TextEncoder().encode('a,b\nx,y\n'));
  for (const pipefail of [false, true]) {
    const result = await shell.exec(`${pipefail ? 'set -o pipefail' : 'set +o pipefail'}; csvcut --unknown /-input | cat`);
    assert.equal(result.exitCode, pipefail ? 2 : 0); assert.equal(result.stdout, '');
    assert.ok(result.stderr.startsWith('usage: csvcut '));
    assert.ok(result.stderr.endsWith('csvcut: error: unrecognized arguments: --unknown\n'));
  }
  const result = await shell.exec('csvcut -c2 -- /-input > /output && cat /output');
  assert.equal(result.exitCode, 0); assert.equal(result.stdout, 'b\ny\n');
  const invalid = await shell.exec("csvcut $'\\xff'");
  assert.equal(invalid.exitCode, 2); assert.equal(invalid.stderr, 'csvcut: Arguments must be valid UTF-8\n');
  const missing = await shell.exec('csvcut /etc/absent-csvcut-control');
  assert.equal(missing.exitCode, 1); assert.equal(fetch.mock.callCount(), 0);
});

test('bundled csvcut exits at version before a later invalid option', async (t) => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvcutCommands());
  t.after(() => shell.dispose());
  const version = await shell.exec('csvcut -V');
  const result = await shell.exec('csvcut -V -u9 /missing.csv');
  assert.equal(version.exitCode, 0);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, version.stdout);
  assert.equal(result.stderr, '');
});
