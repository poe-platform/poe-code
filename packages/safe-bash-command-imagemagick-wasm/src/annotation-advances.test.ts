import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI produce identical RGBA8 pixels
// with the checked-in DejaVuSans font. Retain the complete 48x32 canvas.
const expected = inflateSync(Buffer.from(
  'eJz7/38UDBbw9sOn/xKWUf8rexagiIfktv6fv3Y3iti/f//+G/hm/z967ho9nYgXzFi+9b9vesN/NbfU/z9//YaLr9997L9rQhWK2sOnr/w3DsyjtxPxArvI0v+HTl3+H5DZ9H/jnuNw8R8/f/1Xdkr6f+PeY7hYRt2U/33z1g2EM7GCi9fv/Tf0ywGni1XbD/8Py2tDkS/rmve/fuISMPvz12//5ezi/z979XYgnIoVgNzXNXs1mP39x8//Sk6JKO4D+U/DPe3/7z9//i9avxfDfwMJQOlDxTn5v7Znxn99YJ4EYVm7OIz0AUpfOw6d/e+RVIOSvgYagPKnT2o9itipSzcx8icofzvGVvxXdUlGyd8DDUJz2/7PW7MLQ9zIPxelfMRVvo6CUTAKRsEoGAWjYBSMglEwCkbBKBgFo2AUDGcAAMcykdQ=', 'base64'));

for (const { text, wordSpacing, lineSpacing, origins } of [
  { text: 'AV', wordSpacing: 0, lineSpacing: 0 },
  { text: 'A', wordSpacing: 0, lineSpacing: 0, origins: [[1, 2]] },
  { text: 'A\nA', wordSpacing: 0, lineSpacing: 0, origins: [[1, 2], [1, 16]] },
  { text: 'A\nA', wordSpacing: 0, lineSpacing: 1, origins: [[1, 2], [1, 17]] },
  { text: 'A A', wordSpacing: 0, lineSpacing: 0, origins: [[1, 2], [13, 2]] },
  { text: 'A A', wordSpacing: 2, lineSpacing: 0, origins: [[1, 2], [11, 2]] },
  { text: 'A A', wordSpacing: 4, lineSpacing: 0, origins: [[1, 2], [13, 2]] },
]) test(`matched-font annotation ${JSON.stringify(text)}, word spacing ${wordSpacing}, line spacing ${lineSpacing}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    await writeFuseFile(fs, '/DejaVuSans.ttf', readFileSync(
      new URL('../../safe-bash-command-imagemagick/src/fixtures/DejaVuSans.ttf', import.meta.url)));
    const result = await createMagickCommand().execute({
      command: 'magick', fs, cwd: '/', env: {}, stdin: toByteSource(''),
      args: ['-size', '48x32', 'xc:white', '-font', '/DejaVuSans.ttf', '-pointsize', '11',
        '-density', '72', '-kerning', '0', '-interword-spacing', String(wordSpacing), '-interline-spacing', String(lineSpacing),
        '-fill', '#123456', '-background', 'white', '-gravity', 'NorthWest', '-annotate', '+1+2', text,
        '-write', 'png32:/out.gif', '-depth', '8', '-write', 'rgba:/out.raw',
        '-format', '%wx%h%O:%z;', 'info:/out.meta'],
      signal: AbortSignal.timeout(10000), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    // Controls reuse the recorded A's pixels at the reference glyph origins.
    const pixels = origins ? Buffer.alloc(expected.length, 255) : expected;
    if (origins) for (const [x, y] of origins) for (let row = 0; row < 8; row++) {
      const source = ((2 + row) * 48 + 1) * 4;
      expected.copy(pixels, ((y! + row) * 48 + x!) * 4, source, source + 8 * 4);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')), pixels);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out.meta')), '48x32+0+0:8;');
  } finally { await fs.destroy(); }
});
