import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

test('stdin scratch files work over an externally mutable filesystem without leaking', async (context) => {
  const uuid = 'c45a0878-5630-411b-987f-ae89528e6741';
  context.mock.method(crypto, 'randomUUID', () => uuid);
  const memory = createMemoryFuseFileSystem();
  // A remote adapter cannot atomically inspect lower entries while the overlay commits.
  const fs = new Proxy(memory, { get(target, key) {
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const commandContext = { command: 'magick', fs, cwd: '/', env: { MAGICK_DISK_LIMIT: '0' },
    signal: AbortSignal.timeout(10000),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } };
  const command = createMagickCommand();
  try {
    const source = await command.execute({ ...commandContext, args: ['-size', '4x4', 'xc:red', 'png:-'], stdin: toByteSource('') });
    assert.equal(source.exitCode, 0, Buffer.concat(stderr).toString());
    const png = Buffer.concat(stdout);
    stdout.length = 0;
    // A surviving scratch file must not be published alongside the real output.
    const converted = await command.execute({ ...commandContext, args: ['png:-', '-resize', '2x2', '-depth', '8', '-write', `rgb:/.magick-${uuid}/leftover`, 'rgb:/output'], stdin: toByteSource(png) });
    assert.equal(converted.exitCode, 0, Buffer.concat(stderr).toString());
    assert.deepEqual(await readFuseFile(memory, '/output'), Uint8Array.from([255,0,0,255,0,0,255,0,0,255,0,0]));
    assert.equal(Buffer.concat(stderr).toString(), '');
    const keep = new TextEncoder().encode('KEEP');
    await writeFuseFile(memory, '/output', keep);
    const failed = await command.execute({ ...commandContext, args: ['png:-', '-write', 'rgb:/output', '/missing.png', 'null:'], stdin: toByteSource(png) });
    assert.notEqual(failed.exitCode, 0);
    assert.ok(Buffer.concat(stderr).toString().includes("unable to open image '/missing.png'"));
    assert.deepEqual(await readFuseFile(memory, '/output'), keep);
    assert.deepEqual((await readFuseDirectory(memory, '/')).map(entry => new TextDecoder().decode(entry.name)), ['output']);
  } finally { await memory.destroy(); }
});
