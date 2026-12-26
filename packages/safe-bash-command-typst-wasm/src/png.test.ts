import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createTypstCommand } from '../dist/index.js';

// Recorded with official Typst 0.14.2 at the default 144 ppi.
// Release archive SHA-256: a6044cbad2a954deb921167e257e120ac0a16b20339ec01121194ff9d394996d.
const fills = [
  ['', [255, 255, 255, 255]],
  ['auto', [255, 255, 255, 255]],
  ['none', [0, 0, 0, 0]],
  ['rgb("#00000000")', [0, 0, 0, 0]],
  ['rgb("#ff000080")', [255, 0, 0, 128]],
  ['white', [255, 255, 255, 255]],
  ['rgb("#ff0000")', [255, 0, 0, 255]],
] as const;

function pixels(png: Buffer): Buffer {
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.readUInt32BE(16), 80);
  assert.equal(png.readUInt32BE(20), 60);
  assert.deepEqual([...png.subarray(24, 29)], [8, 6, 0, 0, 0], 'non-interlaced 8-bit RGBA');
  const chunks: Buffer[] = [];
  for (let offset = 8; offset < png.length;) {
    const size = png.readUInt32BE(offset);
    if (png.toString('ascii', offset + 4, offset + 8) === 'IDAT') chunks.push(png.subarray(offset + 8, offset + 8 + size));
    offset += size + 12;
  }
  const scanlines = inflateSync(Buffer.concat(chunks)), decoded = Buffer.alloc(80 * 60 * 4);
  assert.equal(scanlines.length, 60 * (80 * 4 + 1));
  for (let y = 0; y < 60; y++) {
    const filter = scanlines[y * 321]!;
    assert.ok(filter <= 4);
    for (let x = 0; x < 320; x++) {
      const offset = y * 320 + x;
      const left = x >= 4 ? decoded[offset - 4]! : 0;
      const up = y ? decoded[offset - 320]! : 0;
      const upperLeft = y && x >= 4 ? decoded[offset - 324]! : 0;
      const p = left + up - upperLeft;
      const a = Math.abs(p - left), b = Math.abs(p - up), c = Math.abs(p - upperLeft);
      const predictor = [0, left, up, Math.floor((left + up) / 2), a <= b && a <= c ? left : b <= c ? up : upperLeft][filter]!;
      decoded[offset] = scanlines[y * 321 + x + 1]! + predictor;
    }
  }
  return decoded;
}

for (const [fill, background] of fills) for (const output of ['file', 'stdout']) {
  test(`preserves native PNG pixels for ${fill || 'default'} page fill through ${output}`, async () => {
    const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const source = `#set page(width: 40pt, height: 30pt, margin: 0pt${fill ? `, fill: ${fill}` : ''})\n`
      + '#rect(width: 8pt, height: 8pt, fill: blue, stroke: none)';
    try {
      await writeFuseFile(fs, '/main.typ', new TextEncoder().encode(source));
      const result = await createTypstCommand().execute({ command: 'typst',
        args: output === 'file' ? ['compile', '/main.typ', '/result.png'] : ['compile', '-', '-', '--format=png'],
        fs, cwd: '/', env: {}, stdin: toByteSource(output === 'stdout' ? source : ''),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000) });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), '');
      if (output === 'file') assert.equal(Buffer.concat(stdout).length, 0);
      const rgba = pixels(output === 'file' ? Buffer.from(await readFuseFile(fs, '/result.png')) : Buffer.concat(stdout));
      for (const [x, y, expected] of [[60, 40, background], [4, 4, [0, 116, 217, 255]]] as const) {
        const offset = (y * 80 + x) * 4;
        assert.deepEqual([...rgba.subarray(offset, offset + 4)], expected, `pixel (${x}, ${y})`);
      }
    } finally { await fs.destroy(); }
  });
}
