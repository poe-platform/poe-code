import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/exr-part-selection.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded OpenEXR 3.5.5 files, independently decoded with OpenImageIO 3.2.3.0.
// Distinct parts cover HALF/FLOAT, ZIP/PIZ/uncompressed and partial 2x2 tiles.
for (const fixture of fixtures) {
  for (const [partIndex, part] of fixture.parts.entries()) {
    for (const standalone of [false, true]) {
      test(`EXR ${fixture.name} ${standalone ? 'standalone' : 'multipart'} part ${partIndex}`, async () => {
        const fs = createMemoryFuseFileSystem();
        const input = Buffer.from(standalone ? part.input : fixture.input, 'base64');
        try {
          await writeFuseFile(fs, '/in.exr', input);
          let stdout = '';
          let stderr = '';
          const result = await createMagickCommand().execute({
            command: 'magick', args: [
              `/in.exr[${standalone ? 0 : partIndex}]`, '-set', 'colorspace', 'RGB',
              '-define', 'quantum:format=floating-point', '-depth', '32', '-endian', 'LSB',
              '-write', 'rgba:/out.rgba', '-format', '%wx%h', 'info:',
            ],
            fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stdout, `${part.width}x${part.height}`);
          assert.equal(stderr, '');
          assert.equal(Buffer.from(await readFuseFile(fs, '/out.rgba')).toString('hex'), part.rgba);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.exr')), input);
        } finally { await fs.destroy(); }
      });
    }
  }
  for (const partIndex of [3, 99]) {
    test(`EXR ${fixture.name} rejects unavailable part ${partIndex}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Buffer.from(fixture.input, 'base64');
      try {
        await writeFuseFile(fs, '/in.exr', input);
        let stdout = '';
        let stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick', args: [`/in.exr[${partIndex}]`, 'rgba:-'],
          fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.notEqual(result.exitCode, 0);
        assert.match(stderr, /subimage specification returns no images/i);
        assert.equal(stdout, '');
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.exr')), input);
      } finally { await fs.destroy(); }
    });
  }
}
