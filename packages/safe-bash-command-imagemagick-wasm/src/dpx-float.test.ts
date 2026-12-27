import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/dpx-float.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded DPX headers with explicitly encoded IEEE float32 payloads, verified
// against OpenImageIO 3.2.3.0. Binary-exact samples include -0.5, 0.125, 2 and 4.
for (const fixture of fixtures) for (const packing of [0, 1]) for (const explicit of [false, true]) {
  test(`DPX float32 packing ${packing}, ${explicit ? 'explicit' : 'inferred'}: ${fixture.name}`, async () => {
    const input = gunzipSync(Buffer.from(fixture.input, 'base64'));
    const header = new DataView(input.buffer, input.byteOffset, input.byteLength);
    header.setUint16(804, packing, input.toString('ascii', 0, 4) === 'XPDS');
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/in.dpx', input);
      let stdout = '', stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: [
          ...(explicit ? ['-define', 'quantum:format=floating-point'] : []),
          '/in.dpx', '-format', '%w %h', '-write', 'info:', '-set', 'colorspace', 'RGB',
          '-define', 'quantum:format=floating-point', '-depth', '32', '-endian', 'MSB', 'rgba:/out.raw'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.equal(stdout, '8 3');
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')), Buffer.from(fixture.pixels, 'base64'));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.dpx')), input);
    } finally { await fs.destroy(); }
  });
}
