import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { createBytePipe, toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

for (const format of ['wbmp', 'otb']) for (const width of [8, 17, 128, 256]) {
  const height = 8;
  // Author row-aligned bitmaps directly, including WBMP multibyte dimensions
  // and OTB extended dimensions. WBMP uses 1 for white; OTB uses 1 for black.
  const header = format === 'wbmp'
    ? [0, 0, ...(width < 128 ? [width] : [0x80 | (width >> 7), width & 127]), height]
    : width < 256 ? [0, width, height, 1] : [0x10, width >> 8, width & 255, 0, height, 1];
  const stride = Math.ceil(width / 8);
  const input = Buffer.alloc(header.length + stride * height);
  input.set(header);
  const expected = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const white = (x + 2 * y) % 3 !== 0;
    const value = white ? 255 : 0;
    expected.set([value, value, value, 255], (y * width + x) * 4);
    if (format === 'wbmp' ? white : !white) {
      const offset = header.length + y * stride + (x >> 3);
      input[offset] = input[offset]! | (1 << (7 - x % 8));
    }
  }

  for (const mode of ['filename', 'stdin', 'pipeline']) {
    test(`${format} ${width}x${height} exact pixels via ${mode}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const signal = AbortSignal.timeout(10000);
      const pipe = createBytePipe({ signal, highWaterMark: 32 });
      let stderr = '';
      const context = { command: 'magick', fs, cwd: '/', env: {}, signal,
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
      try {
        await writeFuseFile(fs, '/input.bitmap', input);
        await writeFuseFile(fs, '/source.rgba', expected);
        await writeFuseFile(fs, '/out.rgba', Buffer.from('sentinel'));
        const decode = () => createMagickCommand().execute({ ...context,
          args: [mode === 'filename' ? `${format}:/input.bitmap` : `${format}:-`, '-depth', '8', 'rgba:/out.rgba'],
          stdin: mode === 'pipeline' ? pipe.readable : (async function* () {
            if (mode === 'stdin') for (let i = 0; i < input.length; i += 3) yield input.subarray(i, i + 3);
          })(),
          stdout: { async write() { assert.fail('unexpected stdout'); } },
        });
        const results = mode === 'pipeline' ? await Promise.all([
          Promise.resolve(createMagickCommand().execute({ ...context,
            args: ['-size', `${width}x${height}`, '-depth', '8', 'rgba:/source.rgba', `${format}:-`],
            stdin: toByteSource(''), stdout: pipe.writable,
          })).finally(() => pipe.close()),
          decode(),
        ]) : [await decode()];
        assert.deepEqual(results.map(result => result.exitCode), mode === 'pipeline' ? [0, 0] : [0], stderr);
        assert.equal(stderr, '');
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.bitmap')), input);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/source.rgba')), expected);
      } finally {
        await pipe.abort();
        await fs.destroy();
      }
    });
  }
}
