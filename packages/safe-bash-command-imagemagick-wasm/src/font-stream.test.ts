import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { defaultCaptionFont } from '../../safe-bash-command-imagemagick/src/font/default.js';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

test('explicit fonts retain buffered reads and render unchanged pixels', async () => {
  const fs = createMemoryFuseFileSystem();
  const stderr: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, '/font.otf', defaultCaptionFont);
    const read = fs.read.bind(fs);
    let reads = 0;
    let readBytes = 0;
    fs.read = async (...args) => {
      reads++;
      const bytes = await read(...args);
      readBytes += bytes.length;
      return bytes;
    };
    const result = await createMagickCommand().execute({
      command: 'magick', fs, cwd: '/', env: {}, stdin: toByteSource(''),
      args: ['-size', '640x300', 'xc:white', '-font', '/font.otf', '-pointsize', '40', '-fill', 'black',
        '-annotate', '+30+60', 'Wasm text 123', '-annotate', '+30+150', 'Zażółć gęślą jaźń',
        '-annotate', '+30+240', 'Καλημέρα κόσμε', '-depth', '8', 'rgba:/out.rgba'],
      signal: AbortSignal.timeout(10000), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), '');
    // Thousands of tiny reads become thousands of RPCs on a remote filesystem.
    assert.ok(reads < 100, `font rendering issued ${reads} filesystem reads`);
    assert.ok(readBytes < 1024 * 1024, `font rendering read ${readBytes} bytes`);
    assert.deepEqual(await readFuseFile(fs, '/font.otf'), defaultCaptionFont);
    assert.equal(createHash('sha256').update(await readFuseFile(fs, '/out.rgba')).digest('hex'),
      '47928a37d04274a04f43446261d977921e84073e38fec0dccfcc47d0d7b200fe');
  } finally { await fs.destroy(); }
});

for (const truncated of [false, true]) {
  test(`explicit font ${truncated ? 'truncation' : 'absence'} retains upstream diagnostics`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stderr: Uint8Array[] = [];
    try {
      if (truncated) await writeFuseFile(fs, '/font.otf', defaultCaptionFont.subarray(0, 100));
      const result = await createMagickCommand().execute({
        command: 'magick', fs, cwd: '/', env: {}, stdin: toByteSource(''),
        args: ['-size', '10x10', 'xc:white', '-font', '/font.otf', '-annotate', '+0+0', 'A', 'rgba:/out'],
        signal: AbortSignal.timeout(10000), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      assert.equal(result.exitCode, truncated ? 1 : 0);
      assert.match(Buffer.concat(stderr).toString(), truncated
        ? /unable to read font `\/font.otf' @ error\/annotate.c\/RenderFreetype\//
        : /unable to read font `\/font.otf' @ warning\/annotate.c\/RenderType\//);
    } finally { await fs.destroy(); }
  });
}
