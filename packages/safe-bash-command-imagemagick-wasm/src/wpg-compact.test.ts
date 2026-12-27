import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { createBytePipe, toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Independently authored WPG1 RLE and WPG2 raw/RLE records: 63 alternating
// black/white pixels, with one unused padding bit in the last byte of each row.
const fixtures = [
  { name: 'WPG1 RLE', source: '/1dQQxAAAAABFgEAAAAAAA4KAAACAAAAAP///wsTPwABAAEASwBLAAhVVVVVVVVVVBAA',
    widthOffset: 30, lengthOffset: 29, end: 49 },
  { name: 'WPG2 raw', source: '/1dQQxAAAAABFgIAAAAAAAAMAAwAAAIAAAAAAP///wAADgAOPwABAAEAVVVVVVVVVVQAAgAA',
    widthOffset: 36, lengthOffset: 35, end: 50 },
  { name: 'WPG2 RLE', source: '/1dQQxAAAAABFgIAAAAAAAAMAAwAAAIAAAAAAP///wAADgAPPwABAAEBB1VVVVVVVVVUAAIAAA==',
    widthOffset: 36, lengthOffset: 35, end: 51 },
];
const pixels = Buffer.from('AAAA//////8AAAD//////wAAAP//////AAAA//////8AAAD//////wAAAP//////AAAA//////8AAAD//////wAAAP//////AAAA//////8AAAD//////wAAAP//////AAAA//////8AAAD//////wAAAP//////AAAA//////8AAAD//////wAAAP//////AAAA//////8AAAD//////wAAAP//////AAAA//////8AAAD//////wAAAP//////AAAA//////8AAAD//////wAAAP//////AAAA//////8AAAD//////wAAAP//////AAAA//////8AAAD/', 'base64');

for (const fixture of fixtures) for (const mode of ['filename', 'stdin']) {
  const sizes: [number, number][] = [[17, 1], [63, 1]];
  if (fixture.name === 'WPG2 RLE') sizes.push([1, 127]);
  for (const [width, height] of sizes) {
    test(`${fixture.name} ${width}x${height} decodes exact pixels via ${mode}`, async () => {
      const fs = createMemoryFuseFileSystem();
      // WPG2's RST token repeats the first white row 126 times.
      const input = Buffer.from(height === 127
        ? '/1dQQxAAAAABFgIAAAAAAAAMAAwAAAIAAAAAAP///wAADgAKAQB/AAEBAID+fQACAAA='
        : fixture.source, 'base64');
      // The narrow control uses the same complete record and ignores trailing bytes.
      input.writeUInt16LE(width, fixture.widthOffset);
      let stderr = '';
      try {
        await writeFuseFile(fs, '/input.wpg', input);
        await writeFuseFile(fs, '/out.rgba', Buffer.from('sentinel'));
        const result = await createMagickCommand().execute({
          command: 'magick', args: [mode === 'filename' ? 'wpg:/input.wpg' : 'wpg:-',
            '-depth', '8', 'rgba:/out.rgba'], fs, cwd: '/', env: {},
          stdin: toByteSource(mode === 'stdin' ? input : ''), signal: AbortSignal.timeout(10000),
          stdout: { async write() { assert.fail('unexpected stdout'); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')), height === 127
          ? Buffer.alloc(127 * 4, 255) : pixels.subarray(0, width * 4));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.wpg')), input);
      } finally { await fs.destroy(); }
    });
  }

  for (const truncation of ['file', 'record']) {
    test(`${fixture.name} rejects a short ${truncation} via ${mode}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const complete = Buffer.from(fixture.source, 'base64');
      const input = truncation === 'file' ? complete.subarray(0, fixture.end - 1)
        : Buffer.concat([complete.subarray(0, fixture.end - 1), complete.subarray(fixture.end)]);
      // A complete enclosing record must not borrow a raster byte from the next record.
      input[fixture.lengthOffset] = input[fixture.lengthOffset]! - 1;
      let stderr = '';
      try {
        await writeFuseFile(fs, '/input.wpg', input);
        const result = await createMagickCommand().execute({
          command: 'magick', args: [mode === 'filename' ? 'wpg:/input.wpg' : 'wpg:-',
            '-depth', '8', 'rgba:/out.rgba'], fs, cwd: '/', env: {},
          stdin: toByteSource(mode === 'stdin' ? input : ''), signal: AbortSignal.timeout(10000),
          stdout: { async write() { assert.fail('unexpected stdout'); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.notEqual(result.exitCode, 0, 'incomplete raster must fail');
        assert.match(stderr, /insufficient image data|unable to decompress|unexpected end.of.file/i);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.wpg')), input);
      } finally { await fs.destroy(); }
    });
  }
}

for (const [width, height] of [[8, 3], [63, 1], [127, 3], [257, 1], [1, 257]] as const) {
  test(`WPG ${width}x${height} encoder pipeline preserves pixels`, async () => {
    const fs = createMemoryFuseFileSystem();
    const expected = Buffer.from(Array.from({ length: width * height }, (_, i) => {
      const value = width === 1 || i % 2 ? 255 : 0;
      return [value, value, value, 255];
    }).flat());
    const signal = AbortSignal.timeout(10000);
    const pipe = createBytePipe({ signal, highWaterMark: 32 });
    let stderr = '';
    const context = { command: 'magick', fs, cwd: '/', env: {}, signal,
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
    try {
      await writeFuseFile(fs, '/source.rgba', expected);
      const results = await Promise.all([
        Promise.resolve(createMagickCommand().execute({ ...context,
          args: ['-size', `${width}x${height}`, '-depth', '8', 'rgba:/source.rgba', 'wpg:-'],
          stdin: toByteSource(''), stdout: pipe.writable,
        })).finally(() => pipe.close()),
        createMagickCommand().execute({ ...context,
          args: ['wpg:-', '-depth', '8', 'rgba:/out.rgba'], stdin: pipe.readable,
          stdout: { async write() { assert.fail('unexpected stdout'); } },
        }),
      ]);
      assert.deepEqual(results.map(result => result.exitCode), [0, 0], stderr);
      assert.equal(stderr, '');
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/source.rgba')), expected);
    } finally {
      await pipe.abort();
      await fs.destroy();
    }
  });
}
