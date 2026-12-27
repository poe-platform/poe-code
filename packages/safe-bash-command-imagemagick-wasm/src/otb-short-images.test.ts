import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// One-bit rows are padded separately; the extended header uses 16-bit dimensions.
for (const [width, height] of [[4, 1], [7, 1], [8, 1], [9, 1], [17, 1],
  [127, 1], [256, 1], [257, 1], [9, 3], [8, 8], [1, 256]] as const) {
  test(`OTB ${width}x${height} roundtrips complete packed rows and rejects truncation`, async () => {
    const fs = createMemoryFuseFileSystem();
    const pixels = Buffer.from(Array.from({ length: width * height }, (_, i) => {
      const value = (i + Math.floor(i / width)) % 3 ? 255 : 0;
      return [value, value, value, 255];
    }).flat());
    const extended = width >= 256 || height >= 256;
    const header = extended ? Buffer.from([0x10, width >> 8, width & 255,
      height >> 8, height & 255, 1]) : Buffer.from([0, width, height, 1]);
    const stride = Math.ceil(width / 8);
    const expected = Buffer.concat([header, Buffer.alloc(stride * height)]);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (pixels.readUInt8((y * width + x) * 4) === 0) {
        const offset = header.length + y * stride + (x >> 3);
        expected.writeUInt8(expected.readUInt8(offset) | (0x80 >> (x % 8)), offset);
      }
    }
    async function run(args: string[]) {
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args, fs, cwd: '/', env: {}, stdin: toByteSource(''),
        signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      return { exitCode: result.exitCode, stderr };
    }
    try {
      await writeFuseFile(fs, '/source.rgba', pixels);
      assert.deepEqual(await run(['-size', `${width}x${height}`, '-depth', '8',
        'rgba:/source.rgba', 'otb:/encoded.otb']), { exitCode: 0, stderr: '' });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/encoded.otb')), expected);
      await writeFuseFile(fs, '/decoded.rgba', Buffer.from('sentinel'));
      assert.deepEqual(await run(['otb:/encoded.otb', '-depth', '8', 'rgba:/decoded.rgba']),
        { exitCode: 0, stderr: '' });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/decoded.rgba')), pixels);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/source.rgba')), pixels);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/encoded.otb')), expected);

      for (const length of [header.length, expected.length - 1]) {
        const truncated = expected.subarray(0, length);
        await writeFuseFile(fs, '/truncated.otb', truncated);
        const result = await run(['otb:/truncated.otb', '-depth', '8', 'rgba:/truncated.rgba']);
        assert.notEqual(result.exitCode, 0, 'incomplete bitmap must fail');
        assert.match(result.stderr, /insufficient image data|unexpected end.of.file|corrupt image/i);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/truncated.otb')), truncated);
      }
    } finally { await fs.destroy(); }
  });
}
