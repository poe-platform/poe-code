import {expect, test, vi} from 'vitest';
import assert from 'node:assert/strict';
import {createS3FuseFileSystem} from '../src/fs/s3/fuse.js';
import {MockS3Client} from '../src/fs/s3/mock.js';
import {openFuseFile, readFuseFile, writeFuseFile} from '../src/fs/fuse-runtime.js';

test.each(['w', 'a'] as const)('public S3 streaming %s copies only linear bytes', async flag => {
  const transport = new MockS3Client({buckets: ['bucket']});
  const fs = createS3FuseFileSystem({transport, bucket: 'bucket'});
  try {
    for (const size of [512 * 1024, 1024 * 1024, 2 * 1024 * 1024]) {
      const expected = Uint8Array.from({length: size + 7}, (_, i) => i % 251);
      await writeFuseFile(fs, '/file', new Uint8Array());
      let copied = 0;
      const original = Uint8Array.prototype.set;
      const spy = vi.spyOn(Uint8Array.prototype, 'set').mockImplementation(function (this: Uint8Array, source, offset) {
        copied += source.length;
        original.call(this, source, offset);
      });
      try {
        await writeFuseFile(fs, '/file', {async *[Symbol.asyncIterator]() {
          for (let i = 0; i < expected.length; i += 4096) yield expected.subarray(i, i + 4096);
        }}, {flag});
      } finally { spy.mockRestore(); }
      assert.deepEqual(await readFuseFile(fs, '/file'), expected);
      expect(copied).toBeLessThan(expected.length * 8);
    }
  } finally { await fs.destroy(); }
});

test('small overwrites retain input, read, and independently opened snapshots without full copies', async () => {
  const transport = new MockS3Client({buckets: ['bucket']});
  const fs = createS3FuseFileSystem({transport, bucket: 'bucket'});
  const expected = new Uint8Array(2 * 1024 * 1024).fill(3);
  await writeFuseFile(fs, '/file', expected);
  const writer = await openFuseFile(fs, '/file', {flag: 'r', access: 'readwrite'});
  const peer = await openFuseFile(fs, '/file', {flag: 'r', access: 'readwrite'});
  const snapshot = await fs.read(writer.ino, writer.fh, 0n, 128);
  let copied = 0;
  const original = Uint8Array.prototype.set;
  const spy = vi.spyOn(Uint8Array.prototype, 'set').mockImplementation(function (this: Uint8Array, source, offset) {
    copied += source.length;
    original.call(this, source, offset);
  });
  try {
    for (let i = 0; i < 128; i++) {
      const input = Uint8Array.of(i);
      const pending = fs.write!(writer.ino, writer.fh, BigInt(i), input);
      input[0] = 255;
      await pending;
      expected[i] = i;
    }
  } finally { spy.mockRestore(); }
  try {
    expect(copied).toBeLessThan(1024);
    expect(snapshot).toEqual(new Uint8Array(128).fill(3));
    expect(await fs.read(peer.ino, peer.fh, 0n, 128)).toEqual(snapshot);
    await fs.flush!(writer.ino, writer.fh);
    assert.deepEqual(await readFuseFile(fs, '/file'), expected);
    await fs.write!(writer.ino, writer.fh, 0n, Uint8Array.of(255));
    assert.deepEqual(await readFuseFile(fs, '/file'), expected);
  } finally { await writer.release({discard: true}); await peer.release(); await fs.destroy(); }
});

test('S3 spare capacity preserves sparse zeros, truncation and rejected growth', async () => {
  const transport = new MockS3Client({buckets: ['bucket']});
  const fs = createS3FuseFileSystem({transport, bucket: 'bucket', maxReadBytes: 13});
  const writer = await openFuseFile(fs, '/file', {flag: 'w', access: 'readwrite'});
  try {
    await fs.write!(writer.ino, writer.fh, 0n, Uint8Array.of(1, 2, 3));
    await fs.append!(writer.ino, writer.fh, Uint8Array.of(4));
    await fs.write!(writer.ino, writer.fh, 5n, Uint8Array.of(6));
    expect(await fs.read(writer.ino, writer.fh, 0n, 20)).toEqual(Uint8Array.of(1, 2, 3, 4, 0, 6));
    await fs.setattr!(writer.ino, {size: 2n}, writer.fh);
    await fs.write!(writer.ino, writer.fh, 12n, Uint8Array.of(7));
    await expect(fs.append!(writer.ino, writer.fh, Uint8Array.of(8))).rejects.toMatchObject({code: 'EFBIG'});
    expect(await fs.seekEnd!(writer.ino, writer.fh)).toBe(13n);
    await fs.flush!(writer.ino, writer.fh);
    expect(await readFuseFile(fs, '/file')).toEqual(Uint8Array.of(1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 7));
  } finally { await writer.release(); await fs.destroy(); }
});

test.each(['abort', 'producer failure'])('S3 streamed append discards private growth on %s', async failure => {
  const transport = new MockS3Client({buckets: ['bucket']});
  const fs = createS3FuseFileSystem({transport, bucket: 'bucket'});
  const original = Uint8Array.of(1, 2, 3);
  const controller = new AbortController();
  const reason = new Error(failure);
  try {
    await writeFuseFile(fs, '/file', original);
    await expect(writeFuseFile(fs, '/file', {async *[Symbol.asyncIterator]() {
      yield new Uint8Array(4096).fill(4);
      yield new Uint8Array(4096).fill(5);
      if (failure === 'abort') controller.abort(reason);
      else throw reason;
    }}, {flag: 'a', signal: controller.signal})).rejects.toBe(reason);
    expect(await readFuseFile(fs, '/file')).toEqual(original);
  } finally { await fs.destroy(); }
});
