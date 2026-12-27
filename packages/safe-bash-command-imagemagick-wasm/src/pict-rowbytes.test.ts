import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/pict-rowbytes.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Restricted independent decoder for these indexed and component-packed PICTs.
// QuickDraw Appendix A chooses byteCount's size from declared PixMap rowBytes,
// including the unused fourth byte of RGB pixels, not the decoded RGB planes.
// https://developer.apple.com/library/archive/documentation/mac/QuickDraw/QuickDraw-461.html
function decode(bytes: Buffer) {
  let at = 522;
  function take(count: number) {
    assert.ok(count >= 0 && at + count <= bytes.length, 'truncated PICT');
    const result = bytes.subarray(at, at + count);
    at += count;
    return result;
  }
  const word = () => take(2).readUInt16BE();
  let opcode;
  for (;;) {
    if (at % 2) take(1);
    opcode = word();
    if (opcode === 0x11) take(2);
    else if (opcode === 0xc00) take(24);
    else if (opcode === 1) take(word() - 2);
    else if (opcode === 0x1e) continue;
    else {
      assert.ok([0x98, 0x9a, 0x9b].includes(opcode), `unexpected opcode ${opcode}`);
      break;
    }
  }
  const indexed = opcode === 0x98;
  if (!indexed) take(4);
  const rowBytes = word() & 0x7fff;
  const bounds = take(8);
  const width = bounds.readInt16BE(6) - bounds.readInt16BE(2);
  const height = bounds.readInt16BE(4) - bounds.readInt16BE(0);
  word();
  assert.equal(word(), indexed ? 0 : 4, 'packing');
  take(12);
  assert.equal(word(), indexed ? 0 : 16, 'pixel type');
  assert.equal(word(), indexed ? 8 : 32, 'pixel size');
  const components = word();
  assert.ok(indexed ? components === 1 : [3, 4].includes(components));
  assert.equal(word(), 8, 'component size');
  take(12);
  const palette: number[][] = [];
  if (indexed) {
    take(6);
    const colors = word() + 1;
    for (let i = 0; i < colors; i++) {
      const index = word();
      palette[index] = [word() / 257, word() / 257, word() / 257, 255];
    }
  }
  take(18);
  if (opcode === 0x9b) take(word() - 2);
  const pixels: number[] = [];
  for (let y = 0; y < height; y++) {
    const packed = take(rowBytes > 250 ? word() : take(1).readUInt8());
    const row: number[] = [];
    for (let i = 0; i < packed.length;) {
      const control = packed.readUInt8(i++);
      if (control < 128) {
        const count = control + 1;
        assert.ok(i + count <= packed.length, 'literal overrun');
        row.push(...packed.subarray(i, i + count));
        i += count;
      } else if (control > 128) {
        assert.ok(i < packed.length, 'repeat overrun');
        row.push(...Array<number>(257 - control).fill(packed.readUInt8(i++)));
      }
    }
    assert.equal(row.length, width * components, 'decoded row length');
    const decoded = Buffer.from(row);
    for (let x = 0; x < width; x++) {
      if (indexed) {
        const color = palette[decoded.readUInt8(x)];
        assert.ok(color, 'known palette index');
        pixels.push(...color);
      }
      else {
        const red = x + (components === 4 ? width : 0);
        pixels.push(decoded.readUInt8(red), decoded.readUInt8(red + width), decoded.readUInt8(red + 2 * width),
          components === 4 ? decoded.readUInt8(x) : 255);
      }
    }
  }
  if (at % 2) take(1);
  assert.equal(word(), 0xff, 'end opcode');
  assert.equal(at, bytes.length, 'no trailing bytes');
  return Buffer.from(pixels);
}

// RGB/RGBA fixtures were authored from the documented layout. Indexed controls
// are recorded PICT output; all expected pixels are supplied independently.
for (const fixture of fixtures) {
  test(`PICT reads declared rowBytes for ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.input, 'base64');
    try {
      assert.equal(decode(input).toString('hex'), fixture.rgba, 'fixture oracle');
      await writeFuseFile(fs, '/in.pict', input);
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['/in.pict', '-depth', '8', 'rgba:/out.raw'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      const expected = Buffer.from(fixture.rgba, 'hex');
      // The existing PICT reader copies RGB onto an opaque picture canvas.
      if (fixture.kind === 'rgba') for (let i = 3; i < expected.length; i += 4) expected[i] = 255;
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.pict')), input);
    } finally { await fs.destroy(); }
  });

  for (const stream of [false, true]) {
    test(`PICT writes declared rowBytes for ${fixture.name} to ${stream ? 'stdout' : 'file'}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Buffer.from(fixture.rgba, 'hex');
      try {
        await writeFuseFile(fs, '/in.raw', input);
        const stdout: Buffer[] = [];
        let stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick', args: ['-size', `${fixture.width}x${fixture.height}`, '-depth', '8',
            'rgba:/in.raw', ...(fixture.kind === 'rgba' ? [] : ['-alpha', 'off']),
            '-type', fixture.kind === 'indexed' ? 'Palette' : fixture.kind === 'rgba' ? 'TrueColorAlpha' : 'TrueColor',
            stream ? 'pict:-' : '/out.pict'],
          fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
          stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        const written = stream ? Buffer.concat(stdout) : Buffer.from(await readFuseFile(fs, '/out.pict'));
        if (!stream) assert.equal(stdout.length, 0);
        assert.equal(decode(written).toString('hex'), fixture.rgba, 'independently decoded output');
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.raw')), input);
      } finally { await fs.destroy(); }
    });
  }
}
