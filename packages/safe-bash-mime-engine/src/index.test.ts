import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sniffMimeType, acceptsMimeType } from './index.js';
import { classify } from './classify.js';

test('ISO media sniffing requires known brands within the file type box', () => {
  const header = (major: string, compatible = '', minor = '\0\0\0\0') => {
    const bytes = Buffer.from('\0\0\0\0ftyp' + major + minor + compatible);
    bytes.writeUInt32BE(bytes.length);
    return bytes;
  };
  for (const brand of ['xxxx', 'jxl ']) {
    assert.equal(sniffMimeType('unknown', header(brand)), 'application/octet-stream');
    assert.equal(sniffMimeType('unknown', header(brand, 'avif')), 'image/avif');
    assert.equal(sniffMimeType('unknown', header(brand, '', 'avif')), 'application/octet-stream');
    assert.equal(sniffMimeType('unknown', Buffer.concat([header(brand), Buffer.from('avif')])), 'application/octet-stream');
  }
  for (const [brand, mime] of [['isom', 'video/mp4'], ['mp42', 'video/mp4'], ['M4A ', 'audio/mp4'], ['qt  ', 'video/quicktime'], ['3gp4', 'video/3gpp'], ['avif', 'image/avif']]) {
    assert.equal(sniffMimeType('unknown', header(brand!)), mime);
  }
  assert.equal(sniffMimeType('unknown', header('mif1', 'mif1avif')), 'image/avif');
  assert.equal(sniffMimeType('unknown', header('mif3', '', 'avif')), 'image/avif');
  assert.equal(sniffMimeType('unknown', header('xxxx', 'isom')), 'video/mp4');
  for (const [brand, mime] of [['heic', 'image/heic'], ['mif1', 'image/heif'], ['msf1', 'image/heif']]) {
    assert.equal(sniffMimeType('unknown', header('xxxx', brand)), mime);
  }
  const beyondScanLimit = header('xxxx', '\0'.repeat(4080) + 'avif');
  assert.equal(sniffMimeType('unknown', beyondScanLimit), 'application/octet-stream');
  for (const brand of ['msf1', 'hevc', 'hevx']) {
    const invalid = header(brand);
    invalid.writeUInt32BE(15);
    assert.equal(sniffMimeType('unknown', invalid), 'application/octet-stream');
    assert.equal(sniffMimeType('unknown', header(brand).subarray(0, 15)), 'application/octet-stream');
  }
  assert.equal(sniffMimeType('unknown', header('avif').subarray(0, 12)), 'application/octet-stream');
});
test('shared MIME detection preserves signatures, classification and filename fallback', () => {
  assert.equal(sniffMimeType('wrong.txt', Uint8Array.of(137,80,78,71,13,10,26,10)), 'image/png');
  assert.equal(sniffMimeType('unknown', new TextEncoder().encode('{"value":1}')), 'application/json');
  assert.equal(sniffMimeType('/image.png/file.MP4', Uint8Array.of(0)), 'video/mp4');
  assert.equal(classify(new TextEncoder().encode('plain'), true).mime, 'text/plain');
  assert.equal(acceptsMimeType(['image/*'], 'image/png'), true);
  assert.equal(acceptsMimeType(['image/*'], 'image/png\n'), false);
});
