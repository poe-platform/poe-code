import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeHeifImage, type RgbaImage } from '@poe-code/image-ast';

test('bundled image codec honors AVIF depth and rejects unsupported HEVC depth', () => {
  const image: RgbaImage = { width: 2, height: 1, data: Uint8Array.of(18, 69, 137, 255, 205, 19, 36, 255),
    format: 'pam', space: 'srgb', channels: 3, hasAlpha: false, density: 72, depth: 'uchar', bitsPerSample: 10 };
  const bytes = Buffer.from(encodeHeifImage(image, { format: 'avif' }));
  const pixi = bytes.indexOf('pixi'), av1C = bytes.indexOf('av1C');
  assert.ok(pixi > 0 && av1C > 0);
  assert.equal(bytes[pixi + 9], 10);
  assert.equal(bytes[av1C + 6]! & 0x60, 0x40);
  assert.throws(() => encodeHeifImage({ ...image, bitsPerSample: 12 }, { format: 'heic' }),
    { message: 'HEIF codec: HEVC encoder does not support 12-bit output' });
});
