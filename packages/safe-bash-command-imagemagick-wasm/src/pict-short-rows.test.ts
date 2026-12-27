import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/pict-short-rows.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Restricted direct32 RGB decoder. QuickDraw Appendix A requires full unpacked
// pixels for rowBytes < 8, regardless of packType, including the unused byte.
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
  for (;;) {
    if (at % 2) take(1);
    const opcode = word();
    if (opcode === 0x11) take(2);
    else if (opcode === 0xc00) take(24);
    else if (opcode === 1) take(word() - 2);
    else if (opcode === 0x1e) continue;
    else { assert.equal(opcode, 0x9a, 'DirectBitsRect'); break; }
  }
  take(4);
  const rowBytes = word() & 0x7fff;
  const bounds = take(8);
  const width = bounds.readInt16BE(6) - bounds.readInt16BE(2);
  const height = bounds.readInt16BE(4) - bounds.readInt16BE(0);
  word();
  assert.equal(word(), 4, 'packing');
  take(12);
  assert.equal(word(), 16, 'direct pixels');
  assert.equal(word(), 32, 'pixel size');
  assert.equal(word(), 3, 'RGB components');
  assert.equal(word(), 8, 'component size');
  take(30);
  assert.equal(rowBytes, width * 4);
  const pixels: number[] = [];
  for (let y = 0; y < height; y++) {
    if (rowBytes < 8) {
      const row = take(rowBytes);
      for (let x = 0; x < width; x++) pixels.push(row.readUInt8(x * 4 + 1),
        row.readUInt8(x * 4 + 2), row.readUInt8(x * 4 + 3), 255);
      continue;
    }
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
        row.push(...Array<number>(257 - control).fill(packed.readUInt8(i++)));
      }
    }
    assert.equal(row.length, width * 3, 'decoded row length');
    const decoded = Buffer.from(row);
    for (let x = 0; x < width; x++) pixels.push(decoded.readUInt8(x),
      decoded.readUInt8(x + width), decoded.readUInt8(x + 2 * width), 255);
  }
  if (at % 2) take(1);
  assert.equal(word(), 0xff, 'EndPic immediately after rows');
  assert.equal(at, bytes.length, 'no trailing bytes');
  return Buffer.from(pixels);
}

// Recorded indexed inputs and independently authored raw direct32 inputs;
// the 512-byte zero headers are omitted from the recordings. No native tools.
for (const fixture of fixtures) {
  const raw = fixture.name.startsWith('raw-');
  for (const mode of raw ? ['read', 'read-padding'] : ['read', 'write', 'readback']) {
    test(`PICT short rows ${fixture.name} ${mode}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Buffer.concat([Buffer.alloc(512), Buffer.from(fixture.source, 'base64')]);
      if (mode === 'read-padding') {
        for (let y = 0; y < fixture.height; y++) input[input.length - 2 - 4 * fixture.height + y * 4] = 0xa5;
      }
      try {
        if (raw) assert.equal(decode(input).toString('hex'), fixture.expected, 'raw fixture oracle');
        await writeFuseFile(fs, '/in.pict', input);
        const commands = mode === 'write' ? [['/in.pict', '/out.pict']]
          : mode === 'readback' ? [['/in.pict', '/out.pict'], ['/out.pict', '-depth', '8', 'rgba:/out.raw']]
            : [['/in.pict', '-depth', '8', 'rgba:/out.raw']];
        for (const args of commands) {
          let stderr = '';
          const result = await createMagickCommand().execute({
            command: 'magick', args, fs, cwd: '/', env: {},
            stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
            stdout: { async write() { assert.fail('unexpected stdout'); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, '');
        }
        const output = Buffer.from(await readFuseFile(fs, mode === 'write' ? '/out.pict' : '/out.raw'));
        assert.equal((mode === 'write' ? decode(output) : output).toString('hex'), fixture.expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.pict')), input);
      } finally { await fs.destroy(); }
    });
  }
}
