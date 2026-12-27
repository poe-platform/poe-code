import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/dds-masks.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Authored legacy masks and matching RGBA/DX10 controls, independently checked
// with OpenImageIO 3.2.3.0, plus authored 16-bit and DXT controls.
// Expected bytes are recorded, not decoded by the test.
for (const inputPath of ['/in.dds', 'dds:/in.dds'])
  for (const fixture of fixtures) test(`DDS preserves ${fixture.name} RGBA via ${inputPath}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.input, 'base64');
    try {
      await writeFuseFile(fs, '/in.dds', input);
      await writeFuseFile(fs, '/out.raw', Buffer.from('sentinel'));
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: [inputPath, '-depth', '8', 'rgba:/out.raw'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail('Unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'), fixture.expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.dds')), input);
    } finally { await fs.destroy(); }
  });
