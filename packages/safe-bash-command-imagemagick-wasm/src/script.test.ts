import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, mkdirFusePath, symlinkFusePath } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));
const encode = (text: string) => new TextEncoder().encode(text);

for (const fail of [false, true]) {
  test(`replacing an existing image larger than a transfer block (${fail ? 'failure' : 'success'})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const original = new Uint8Array(1024 * 1024).fill(42);
    const stderr: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, '/out.raw', original);
      const result = await createMagickCommand().execute({ command: 'magick',
        args: ['-size', '1x1', 'xc:blue', '-depth', '8',
          ...(fail ? ['-write', 'rgba:/out.raw', '/missing.png', 'null:'] : ['rgba:/out.raw'])],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000) });
      if (fail) {
        assert.notEqual(result.exitCode, 0);
        assert.ok(Buffer.concat(stderr).toString().includes("unable to open image '/missing.png'"));
        assert.deepEqual(await readFuseFile(fs, '/out.raw'), original);
      } else {
        assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
        assert.deepEqual(await readFuseFile(fs, '/out.raw'), Uint8Array.of(0, 0, 255, 255));
      }
    } finally { await fs.destroy(); }
  });
}

for (const tail of ["-print 'unterminated", '-resize', '-no-such-option', '-read /missing.png', '-script /render.txt', '-limit width 1 -size 2x1 -read xc:blue']) {
  test(`failed script preserves existing images: ${tail}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stderr: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, '/out.raw', encode('KEEP'));
      await writeFuseFile(fs, '/render.txt', encode('-size 1x1 -read xc:red -depth 8 -write rgba:/out.raw ' + tail));
      const result = await createMagickCommand().execute({ command: 'magick', args: ['-script', '/render.txt'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000) });
      assert.notEqual(result.exitCode, 0);
      assert.ok(Buffer.concat(stderr).length > 0);
      assert.deepEqual(await readFuseFile(fs, '/out.raw'), encode('KEEP'));
    } finally { await fs.destroy(); }
  });
}

test('script tokenization, ordering and file publication use the supplied filesystem', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    await mkdirFusePath(fs, '/images');
    await writeFuseFile(fs, '/images/first image.raw', encode('OLD'));
    await symlinkFusePath(fs, '/images/first image.raw', '/first.raw');
    await writeFuseFile(fs, '/render.txt', encode('# comment\r\n-size 1x1\n-read "xc:#ff0000"\n-depth 8\n-write rgba:/first.raw\n-negate\n-write rgba:/images/second\\ image.raw\n-write rgba:-\n'));
    const result = await createMagickCommand().execute({ command: 'magick', args: ['-script', '/render.txt'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000) });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.deepEqual(await readFuseFile(fs, '/images/first image.raw'), Uint8Array.of(255, 0, 0, 255));
    assert.deepEqual(await readFuseFile(fs, '/images/second image.raw'), Uint8Array.of(0, 255, 255, 255));
    assert.deepEqual(Buffer.concat(stdout), Buffer.from([0, 255, 255, 255]));
  } finally { await fs.destroy(); }
});

test('script and image bytes share input limits and failed limits preserve outputs', async () => {
  const fs = createMemoryFuseFileSystem();
  const script = encode('-size 1x1 -depth 8 -read rgba:/input.raw -write rgba:/out.raw');
  try {
    await writeFuseFile(fs, '/render.txt', script);
    await writeFuseFile(fs, '/input.raw', Uint8Array.of(255, 0, 0, 255));
    for (const maxInputBytes of [script.length - 1, script.length + 3, script.length + 128]) {
      await writeFuseFile(fs, '/out.raw', encode('KEEP'));
      const totals: number[] = [], stderr: Uint8Array[] = [];
      const result = await createMagickCommand({ limits: { maxInputBytes } }).execute({
        command: 'magick', args: ['-script', '/render.txt'], fs, cwd: '/', env: {}, stdin: toByteSource(''),
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        inputBudget: { maxBytes: Infinity, check(bytes) { totals.push(bytes); } }, signal: AbortSignal.timeout(5000),
      });
      assert.ok(totals.includes(script.length));
      if (maxInputBytes === script.length + 128) {
        assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
        assert.ok(totals.at(-1)! >= script.length + 4);
        assert.deepEqual(await readFuseFile(fs, '/out.raw'), Uint8Array.of(255, 0, 0, 255));
      } else {
        assert.notEqual(result.exitCode, 0);
        assert.ok(Buffer.concat(stderr).toString().includes('input limit'));
        assert.deepEqual(await readFuseFile(fs, '/out.raw'), encode('KEEP'));
      }
    }
  } finally { await fs.destroy(); }
});

test('script cancellation discards writes and releases staging and worker memory', async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  let reserved = 0, released = 0;
  try {
    await writeFuseFile(fs, '/out.raw', encode('KEEP'));
    await writeFuseFile(fs, '/render.txt', encode('-read xc:red -depth 8 -write rgba:/out.raw -print stop -negate -write rgba:/out.raw'));
    await assert.rejects(async () => createMagickCommand({ limits: { memoryBytes: 32 * 1024 * 1024 } }).execute({
      command: 'magick', args: ['-script', '/render.txt'], fs, cwd: '/', env: {}, stdin: toByteSource(''),
      stdout: { async write() { controller.abort(new Error('script cancelled')); } }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { released += bytes; }; } }, signal: controller.signal,
    }), /script cancelled/);
    assert.equal(released, reserved);
    assert.ok(reserved > 32 * 1024 * 1024);
    assert.deepEqual(await readFuseFile(fs, '/out.raw'), encode('KEEP'));
  } finally { await fs.destroy(); }
});

test('generated script images obey the Wasm memory ceiling', async () => {
  const fs = createMemoryFuseFileSystem();
  const stderr: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, '/out.raw', encode('KEEP'));
    await writeFuseFile(fs, '/render.txt', encode('-limit disk 0 -size 4096x4096 -read xc:red -write rgba:/out.raw'));
    const result = await createMagickCommand({ limits: { memoryBytes: 32 * 1024 * 1024 } }).execute({
      command: 'magick', args: ['-script', '/render.txt'], fs, cwd: '/', env: {}, stdin: toByteSource(''),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000),
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(Buffer.concat(stderr).toString().includes('cache') || Buffer.concat(stderr).toString().includes('memory'));
    assert.deepEqual(await readFuseFile(fs, '/out.raw'), encode('KEEP'));
  } finally { await fs.destroy(); }
});
