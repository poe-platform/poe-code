import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixture from './fixtures/pict-picture-size.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded 8x1 RGB PICT, independently verified with TwelveMonkeys ImageIO.
// Zero-word NOPs before EndPic vary only the picture size. PICT v2 opcodes
// are word-aligned, so 0x7e/0x80 straddle the low-byte sign boundary.
const base = Buffer.from(fixture.source, 'base64');
for (const size of [0x00fe, 0x0100, 0x017e, 0x0180, 0x01fe, 0x0200,
  0x7f7e, 0x7f80, 0x7ffe, 0x8000, 0x807e, 0x8080]) {
  for (const header of ['headerless', 'standard', 'ole']) {
    for (const format of ['pict', 'pct']) {
      test(`${format} ${header} picture size 0x${size.toString(16)}`, async () => {
        assert.equal(base.readUInt16BE(), base.length);
        assert.equal(base.readUInt16BE(base.length - 2), 0xff, 'EndPic');
        const picture = Buffer.concat([base.subarray(0, -2), Buffer.alloc(size - base.length), base.subarray(-2)]);
        picture.writeUInt16BE(size);
        assert.equal(picture.readUInt16BE(), picture.length, 'declared size matches picture length');
        const input = header === 'standard' ? Buffer.concat([Buffer.alloc(512), picture])
          : header === 'ole' ? Buffer.concat([Buffer.from('PICT'), picture]) : picture;
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, `/in.${format}`, input);
          let stderr = '';
          const result = await createMagickCommand().execute({
            command: 'magick', args: [`/in.${format}`, '-depth', '8', 'rgba:/out.raw'],
            fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
            stdout: { async write() { assert.fail('unexpected stdout'); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, '');
          assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'), fixture.expected);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, `/in.${format}`)), input);
        } finally { await fs.destroy(); }
      });
    }
  }
}
