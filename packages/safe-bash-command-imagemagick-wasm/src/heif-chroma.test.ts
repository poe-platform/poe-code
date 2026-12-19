import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

for (const format of ['heic', 'avif']) for (const quality of ['75', '100']) {
  test(`HEIF chroma controls ${format} output at quality ${quality}`, async () => {
    const fs = createMemoryFuseFileSystem(), stderr: Uint8Array[] = [];
    try {
      for (const chroma of ['420', '444']) {
        const result = await createMagickCommand().execute({ command: 'magick',
          args: ['-size', '8x6', 'xc:red', '-depth', '8', '-quality', quality, '-define', `heic:chroma=${chroma}`, `/out.${format}`],
          fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
          stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
        assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
        const bytes = Buffer.from(await readFuseFile(fs, `/out.${format}`));
        const offset = bytes.indexOf(format === 'heic' ? 'hvcC' : 'av1C');
        assert.ok(offset > 0);
        // Opaque input has only a color configuration, without auxiliary alpha.
        assert.equal(format === 'heic' ? bytes[offset + 20]! & 3 : bytes[offset + 6]! & 28,
          format === 'heic' ? chroma === '444' ? 3 : 1 : chroma === '444' ? 0 : 12);
      }
    } finally { await fs.destroy(); }
  });
}
