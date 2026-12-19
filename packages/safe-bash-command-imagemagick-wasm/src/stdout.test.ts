import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, FsError } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

test('verbose image inspection uses bounded stdout writes and recovers after output errors', async () => {
  const fs = createMemoryFuseFileSystem();
  const pixels = Uint8Array.from({ length: 7 * 5 * 3 }, (_, i) => (i * 31 + (i >> 3)) % 256);
  const source = Buffer.concat([Buffer.from('P6\n7 5\n255\n'), pixels]);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = { command: 'magick', fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } };
  try {
    await writeFuseFile(fs, '/source.ppm', source);
    const args = ['identify', '-verbose', '/source.ppm'];
    const result = await createMagickCommand().execute({ ...context, args, signal: AbortSignal.timeout(5000) });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), '');
    const report = Buffer.concat(stdout).toString();
    assert.match(report, /Geometry: 7x5\+0\+0/);
    assert.match(report, /Colorspace: sRGB/);
    assert.match(report, /Channel statistics:/);
    assert.match(report, /Version: ImageMagick 7\.1\.2-38/);
    assert.ok(stdout.length <= 8, `identify used ${stdout.length} writes for ${Buffer.byteLength(report)} bytes`);
    stdout.length = 0;
    const limited = await createMagickCommand({ limits: { maxOutputBytes: 1024 } }).execute({ ...context, args, signal: AbortSignal.timeout(5000) });
    assert.equal(limited.exitCode, 1);
    assert.match(Buffer.concat(stderr).toString(), /output limit exceeded/);
    const reason = new FsError('EPIPE');
    await assert.rejects(Promise.resolve(createMagickCommand().execute({ ...context, args, signal: AbortSignal.timeout(5000),
      stdout: { async write() { throw reason; } } })), error => error === reason);
    stdout.length = 0;
    stderr.length = 0;
    const recovery = await createMagickCommand().execute({ ...context, args: ['/source.ppm', '-depth', '8', 'rgb:-'], signal: AbortSignal.timeout(5000) });
    assert.equal(recovery.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), '');
    assert.deepEqual(Buffer.concat(stdout), Buffer.from(pixels));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/source.ppm')), source);
  } finally { await fs.destroy(); }
});

test('ImageMagick flushes binary stdout across buffer boundaries and partial metadata on failure', async () => {
  const fs = createMemoryFuseFileSystem();
  const pixels = Uint8Array.from({ length: 224 * 128 * 3 }, (_, i) => (i * 31 + (i >> 8)) % 256);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = { command: 'magick', fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } };
  try {
    await writeFuseFile(fs, '/source.ppm', Buffer.concat([Buffer.from('P6\n224 128\n255\n'), pixels]));
    const result = await createMagickCommand().execute({ ...context, args: ['/source.ppm', '-depth', '8', 'rgb:-'], signal: AbortSignal.timeout(5000) });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), '');
    assert.deepEqual(Buffer.concat(stdout), Buffer.from(pixels));
    assert.ok(stdout.length <= 8, `binary stdout used ${stdout.length} writes`);
    stdout.length = 0;
    const failed = await createMagickCommand().execute({ ...context,
      args: ['identify', '-format', '%wx%h\n', '/source.ppm', '/missing.ppm'], signal: AbortSignal.timeout(5000) });
    assert.equal(failed.exitCode, 1);
    assert.equal(Buffer.concat(stdout).toString(), '224x128\n');
    assert.match(Buffer.concat(stderr).toString(), /No such file/);
  } finally { await fs.destroy(); }
});
