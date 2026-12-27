import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/mat-gray-frames.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// SciPy-authored uncompressed uint8 arrays, independently read back to verify
// their source samples. Gray/RGB sequences contain pattern, inverse and half
// intensity frames; the recorded RGBA expectations follow those source arrays.
for (const fixture of fixtures) for (const firstOnly of [false, true]) {
  for (const stdin of [false, true]) {
    test(`MAT ${fixture.name}, ${firstOnly ? 'one frame' : 'all frames'}, ${stdin ? 'stdin' : 'file'}`, async () => {
      let input = Buffer.from(fixture.source, 'base64');
      const height = input.readUInt32LE(160), width = input.readUInt32LE(164);
      const sequence = input.readUInt32LE(156) === 16;
      let frames = sequence ? input.readUInt32LE(172) : 1;
      if (sequence && firstOnly) {
        // Retain a genuine H×W×C×1 array, including its four-dimensional tag.
        const bytes = height * width * input.readUInt32LE(168);
        input = Buffer.from(input.subarray(0, 192 + Math.ceil(bytes / 8) * 8));
        input.writeUInt32LE(input.length - 136, 132);
        input.writeUInt32LE(1, 172);
        input.writeUInt32LE(bytes, 188);
        input.fill(0, 192 + bytes);
        frames = 1;
      }
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, '/in.mat', input);
        await writeFuseFile(fs, '/out.raw', Buffer.from('sentinel'));
        let stdout = '', stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick',
          args: [stdin ? 'mat:-' : '/in.mat', '-format', '%wx%h;', '-write', 'info:', '-depth', '8', 'rgba:/out.raw'],
          fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''),
          signal: AbortSignal.timeout(10000),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        assert.equal(stdout, `${width}x${height};`.repeat(frames));
        assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'),
          fixture.expected.slice(0, width * height * frames * 8));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), input);
      } finally { await fs.destroy(); }
    });
  }
}
