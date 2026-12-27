import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

for (const endian of ['MSB', 'LSB']) for (const width of [6, 7, 8, 9]) {
  const little = endian === 'LSB';
  const height = 3;
  const codes = Array.from({ length: width * height * 4 }, (_, i) =>
    [0, 4095, 2047, 1, 4094, 2048, 17, 3073][i] ?? (i * 1451 + 37) % 4096);
  const words = Buffer.alloc(codes.length * 2);
  const slots = new DataView(words.buffer, words.byteOffset, words.byteLength);
  codes.forEach((code, i) => slots.setUint16(i * 2, code << 4, little));
  assert.equal(words.subarray(0, 8).toString('hex'), little ? '0000f0fff07f1000' : '0000fff07ff00010');

  for (const direction of ['read', 'write']) {
    test(`DPX filled RGBA12 ${direction}: width ${width}, ${endian}`, async () => {
      // Author the filled representation independently of ImageMagick's writer.
      const header = Buffer.alloc(2048);
      const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
      header.write(little ? 'XPDS' : 'SDPX');
      header.write('V2.0', 8);
      for (const [offset, value] of [[4, 2048], [16, 2048 + words.length],
        [24, 1664], [28, 384], [772, width], [776, height], [808, 2048]]) {
        view.setUint32(offset!, value!, little);
      }
      view.setUint16(770, 1, little);
      header[800] = 51;
      header[801] = 2; // Linear transfer.
      header[803] = 12;
      view.setUint16(804, 1, little); // Filled method A.
      const pam = Buffer.alloc(codes.length * 2);
      codes.forEach((code, i) => pam.writeUInt16BE(code, i * 2));
      const input = direction === 'read' ? Buffer.concat([header, words]) : Buffer.concat([
        Buffer.from(`P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH 4\nMAXVAL 4095\nTUPLTYPE RGB_ALPHA\nENDHDR\n`), pam,
      ]);
      const path = direction === 'read' ? '/in.dpx' : '/in.pam';
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, path, input);
        let stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick', args: [path, '-set', 'colorspace', 'RGB',
            ...(direction === 'read'
              ? ['-define', 'quantum:format=floating-point', '-depth', '32', '-endian', 'MSB', 'rgba:/out.raw']
              : ['-depth', '12', '-endian', endian, '/out.dpx'])],
          fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
          stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), input);
        const output = Buffer.from(await readFuseFile(fs, direction === 'read' ? '/out.raw' : '/out.dpx'));
        if (direction === 'read') {
          assert.equal(output.length, codes.length * 4);
          for (const [i, code] of codes.entries()) {
            assert.ok(Math.abs(output.readFloatBE(i * 4) - code / 4095) <= 1 / 65535,
              `sample ${i}: ${output.readFloatBE(i * 4)} != ${code}/4095`);
          }
        } else {
          const encoded = new DataView(output.buffer, output.byteOffset, output.byteLength);
          assert.equal(output.toString('ascii', 0, 4), little ? 'XPDS' : 'SDPX');
          assert.equal(encoded.getUint32(772, little), width);
          assert.equal(encoded.getUint32(776, little), height);
          assert.equal(output[800], 51);
          assert.equal(output[803], 12);
          assert.equal(encoded.getUint16(804, little), 1);
          const offset = encoded.getUint32(808, little);
          assert.equal(output.length - offset, words.length);
          // Decode the declared slots directly; a product round trip masks this bug.
          for (const [i, code] of codes.entries()) {
            assert.equal(encoded.getUint16(offset + i * 2, little), code << 4, `sample ${i}`);
          }
        }
      } finally { await fs.destroy(); }
    });
  }
}

for (const endian of ['MSB', 'LSB']) {
  test(`raw byte-packed RGBA12 output retains its layout: ${endian}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from('0000ffff7fff0010', 'hex');
    try {
      await writeFuseFile(fs, '/in.raw', input);
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['-size', '1x1', '-depth', '16', '-endian', 'MSB', 'rgba:/in.raw',
          '-depth', '12', '-endian', endian, 'rgba:/out.raw'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'), '000fff7ff001');
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.raw')), input);
    } finally { await fs.destroy(); }
  });
}
