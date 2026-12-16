import { readFuseFile, realpathFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from 'node:assert/strict';
import test from 'node:test';
import { Shell, agentCommands, createMemoryFuseFileSystem } from '../../src/index.js';
import { fold, foldCommands } from '../../src/commands/fold/index.js';

const encoder = new TextEncoder();

test('private fold executes actual pipes, redirects and VFS scripts with SDK parity', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(agentCommands()).use(foldCommands({ replace: true }));
  t.after(() => shell.dispose());
  await writeFuseFile(fs, '/input', encoder.encode('界界界\n'));
  await writeFuseFile(fs, '/run.sh', encoder.encode('cat /input | fold -b -w5 > /output; cat /output'));
  const expected = '界\n界\n界\n';
  const script = await shell.exec('sh /run.sh');
  assert.equal(script.exitCode, 0); assert.equal(script.stderr, ''); assert.equal(script.stdout, expected);
  assert.deepEqual(await readFuseFile(fs, '/output'), encoder.encode(expected));
  shell.use({ name: 'sdk-fold-boundary', setup(host) {
    host.commands.register({ name: 'sdk-fold', execute(context) { return fold(context, { width: 5, mode: 'bytes', files: ['/input'] }); } });
  } });
  assert.deepEqual(await shell.exec('sdk-fold'), await shell.exec('fold -b -w5 /input'));
  const partial = await shell.exec('fold -w2 /missing /input > /partial');
  assert.equal(partial.exitCode, 1);
  assert.match(partial.stderr, /No such file/);
  assert.deepEqual(await readFuseFile(fs, '/partial'), encoder.encode(expected));
});

test('fold redirection has shell truncation semantics through same-file symlink aliases', async t => {
  // Fold writes only stdout. Shell opens/truncates its redirect before reading
  // operands: this is deliberately qualified as destructive, not atomic output.
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(foldCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, '/source', encoder.encode('abcdef'));
  await symlinkFusePath(fs, '/source', '/alias');
  assert.equal(await realpathFusePath(fs, '/source'), await realpathFusePath(fs, '/alias'));
  const result = await shell.exec('fold -w3 /source > /alias');
  assert.equal(result.exitCode, 0); assert.equal(result.stdout, ''); assert.equal(result.stderr, '');
  assert.deepEqual(await readFuseFile(fs, '/source'), new Uint8Array());
});

test('fold cannot resolve an absent VFS path using host files, URLs or executables', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(foldCommands());
  t.after(() => shell.dispose());
  const denied = t.mock.method(globalThis, 'fetch', () => { throw new Error('Network denied'); });
  for (const operand of ['/etc/passwd', 'https://example.invalid/secret', '/usr/bin/fold']) {
    const result = await shell.exec(`fold '${operand}'`);
    assert.equal(result.exitCode, 1); assert.equal(result.stdout, ''); assert.match(result.stderr, /No such file/);
  }
  assert.deepEqual(await shell.exec('/usr/bin/fold /etc/passwd'), await shell.exec('fold /etc/passwd'));
  assert.equal((await shell.exec('/usr/local/bin/fold')).exitCode, 127);
  assert.equal(denied.mock.callCount(), 0);
});

for (const standalone of [false, true]) {
  test(`bundled ${standalone ? 'standalone' : 'family'} fold honors shell locale variables`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(agentCommands());
    if (standalone) shell.use(foldCommands({ replace: true }));
    t.after(() => shell.dispose());
    await writeFuseFile(fs, '/input', encoder.encode('é'));
    const result = await shell.exec('LC_ALL=C fold -w1 /input > /output');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, '');
    assert.deepEqual(await readFuseFile(fs, '/output'), Uint8Array.of(0xc3, 10, 0xa9));
    const utf8 = await shell.exec('LC_ALL=C.UTF-8 fold -w1 /input');
    assert.equal(utf8.exitCode, 0);
    assert.equal(utf8.stderr, '');
    assert.equal(utf8.stdout, 'é');
    const unsupported = await shell.exec('LC_ALL=ja_JP.EUC-JP fold -w1 /input');
    assert.equal(unsupported.exitCode, 1);
    assert.equal(unsupported.stdout, '');
    assert.equal(unsupported.stderr, 'fold: Unavailable locale profile\n');
    assert.deepEqual(await readFuseFile(fs, '/input'), encoder.encode('é'));
  });
}
