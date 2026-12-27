import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/mat-compressed-frames.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// SciPy-recorded H×W×3×3 uint8 arrays and independently calculated RGBA pixels.
// Keep the leading 1–3 frames; zero selects an ordinary H×W×3 RGB matrix.
function matrix(source: Buffer, frames: number, pixels: number, compressed: boolean): Buffer {
  const length = pixels * 3 * (frames || 1);
  const bytes = Buffer.concat([source.subarray(128, 192), source.subarray(192, 192 + length), Buffer.alloc((8 - length % 8) % 8)]);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.writeUInt32LE(frames ? 16 : 12, 28);
  bytes.writeUInt32LE(frames, 44);
  bytes.writeUInt32LE(length, 60);
  if (!compressed) return bytes;
  const payload = deflateSync(bytes);
  const tag = Buffer.alloc(8);
  tag.writeUInt32LE(15); // miCOMPRESSED has no trailing alignment bytes.
  tag.writeUInt32LE(payload.length, 4);
  return Buffer.concat([tag, payload]);
}

for (const fixture of fixtures) for (const frames of [0, 1, 2, 3]) {
  for (const compressed of [false, true]) for (const following of ['none', 'plain', 'compressed']) {
    for (const stdin of [false, true]) {
      test(`MAT ${fixture.width}x${fixture.height} ${frames} frames, compressed=${compressed}, following=${following}, stdin=${stdin}`, async () => {
        const source = Buffer.from(fixture.source, 'base64');
        const pixels = fixture.width * fixture.height;
        const matrices = [matrix(source, frames, pixels, compressed)];
        const expected = [Buffer.from(fixture.expected, 'hex').subarray(0, (frames || 1) * pixels * 4)];
        if (following !== 'none') {
          // An ordinary H×W×3 RGB matrix after the sequence must also survive.
          matrices.push(matrix(source, 0, pixels, following === 'compressed'));
          expected.push(Buffer.from(fixture.expected, 'hex').subarray(0, pixels * 4));
        }
        const input = Buffer.concat([source.subarray(0, 128), ...matrices]);
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, '/in.mat', input);
          await writeFuseFile(fs, '/out.raw', Buffer.from('sentinel'));
          let stdout = '', stderr = '';
          const result = await createMagickCommand().execute({
            command: 'magick', args: [stdin ? 'mat:-' : '/in.mat', '-format', '%wx%h;', '-write', 'info:-', '-depth', '8', 'rgba:/out.raw'],
            fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''), signal: AbortSignal.timeout(10000),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, '');
          assert.equal(stdout, `${fixture.width}x${fixture.height};`.repeat((frames || 1) + (following === 'none' ? 0 : 1)));
          assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')), Buffer.concat(expected));
          assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), input);
        } finally { await fs.destroy(); }
      });
    }
  }
}
