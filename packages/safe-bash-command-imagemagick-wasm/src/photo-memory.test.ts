import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

for (const memoryMiB of [512, 256]) {
  test(`24 MP resize respects a ${memoryMiB} MiB Wasm heap without disk spill`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    try {
      const result = await createMagickCommand({ limits: { memoryBytes: memoryMiB * 1024 * 1024 } }).execute({
        command: 'magick', args: ['-size', '4284x5712', 'xc:#123456', '-resize', '1500x2000',
          '-format', '%w %h %[pixel:p{0,0}]', 'info:'],
        fs, cwd: '/', env: { MAGICK_DISK_LIMIT: '0' }, stdin: toByteSource(''),
        signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      if (memoryMiB === 512) {
        assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
        assert.equal(Buffer.concat(stdout).toString(), '1500 2000 srgb(18,52,86)');
        assert.equal(Buffer.concat(stderr).toString(), '');
      } else {
        assert.notEqual(result.exitCode, 0);
        assert.match(Buffer.concat(stderr).toString(), /cache resources exhausted/);
        assert.equal(Buffer.concat(stdout).length, 0);
      }
    } finally { await fs.destroy(); }
  });
}
