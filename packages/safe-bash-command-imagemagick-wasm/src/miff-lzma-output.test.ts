import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { before, test } from 'node:test';
import { constants, inflateSync } from 'node:zlib';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

for (const width of [1, 2]) for (const depth of [8, 16, 32]) for (const compression of ['LZMA', 'None', 'Zip']) {
  for (const pipe of [false, true]) test(`writes exact ${width}x2 ${depth}-bit RGBA ${compression} MIFF frames through ${pipe ? 'binary streams' : 'files'}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const frames = [Buffer.alloc(width * depth), Buffer.alloc(width * depth)];
    const floating = [-0.5, 0.25, 1.5, 0, 0, 0.5, 0, 0.25, 0.125, 0.75, 0.5, 0.5, 0.5, 1, 2, 1];
    for (const [frame, pixels] of frames.entries()) for (let i = 0; i < width * 8; i++) {
      if (depth === 8) pixels[i] = (frame * 127 + i * 31) % 256;
      else if (depth === 16) pixels.writeUInt16BE((frame * 33001 + i * 3011) % 65536, i * 2);
      else pixels.writeFloatBE(floating[(i + frame * 4) % floating.length]!, i * 4);
    }
    // Author uncompressed MIFF directly, including HDR values and partial alpha.
    // Both frames have distinct samples so missing/repeated frames cannot pass.
    const header = Buffer.from(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=${width} rows=2 depth=${depth}\ncolorspace=sRGB\ncompression=None\n${depth === 32 ? 'quantum:format=floating-point\n' : ''}\f\n:\x1a`);
    const input = Buffer.concat(frames.flatMap(pixels => [header, pixels]));
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, '/input.miff', input);
      const result = await createMagickCommand().execute({
        command: 'magick', args: [pipe ? 'miff:-' : '/input.miff', '-compress', compression, pipe ? 'miff:-' : '/output.miff'],
        fs, cwd: '/', env: {}, stdin: toByteSource(pipe ? input : ''), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).length, 0);
      const output = pipe ? Buffer.concat(stdout) : Buffer.from(await readFuseFile(fs, '/output.miff'));
      let offset = 0;
      for (const pixels of frames) {
        const end = output.indexOf(Buffer.from(':\x1a'), offset);
        assert.ok(end > offset, 'MIFF header terminator');
        const encodedHeader = output.toString('ascii', offset, end);
        assert.match(encodedHeader, /^id=ImageMagick/);
        assert.match(encodedHeader, new RegExp(`compression=${compression}\\b`));
        assert.match(encodedHeader, new RegExp(`depth=${depth}\\b`));
        assert.match(encodedHeader, new RegExp(`columns=${width}\\s+rows=2\\b`));
        if (depth === 32) assert.match(encodedHeader, /quantum:format=floating-point/);
        offset = end + 2;
        if (compression === 'None') {
          assert.deepEqual(output.subarray(offset, offset + pixels.length), pixels);
          offset += pixels.length;
        } else {
          const chunks: Buffer[] = [];
          while (offset < output.length && output.toString('ascii', offset, offset + 14) !== 'id=ImageMagick') {
            const length = output.readUInt32BE(offset);
            offset += 4;
            assert.ok(length > 0 && offset + length <= output.length, 'complete compressed chunk');
            chunks.push(output.subarray(offset, offset + length));
            offset += length;
          }
          const compressed = Buffer.concat(chunks);
          // Decode the actual payload independently of ImageMagick.
          const decoded = compression === 'LZMA'
            ? execFileSync('xz', ['--decompress', '--stdout'], { input: compressed })
            : inflateSync(compressed, { finishFlush: constants.Z_SYNC_FLUSH });
          assert.deepEqual(decoded, pixels);
        }
      }
      assert.equal(offset, output.length, 'all frames consumed');
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.miff')), input);
    } finally { await fs.destroy(); }
  });
}
