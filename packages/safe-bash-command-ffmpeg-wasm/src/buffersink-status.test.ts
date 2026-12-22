import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createFfmpegCommand, preloadFfmpegWasm } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded FFmpeg 7.0.2: zero outputs return 218; zero inputs return 234.
for (const [option, inputArgs, format, filters] of [
  ['-vf', ['-f', 'rawvideo', '-pixel_format', 'gray', '-video_size', '16x16'], 'rawvideo',
    ['buffersink', 'color=s=16x16']],
  ['-af', ['-f', 's16le', '-ar', '8000', '-ac', '1'], 's16le',
    ['abuffersink', 'anullsrc=r=8000:cl=mono']]
] as const) {
  for (const [index, filter] of filters.entries()) {
    test(`${filter} validates graph endpoints before publishing output`, async () => {
      for (const output of ['/new', '/existing', 'pipe:1']) {
        const fs = createMemoryFuseFileSystem();
        const input = Uint8Array.from({ length: 256 }, (_, i) => (41 * i + 31) % 256);
        const original = new TextEncoder().encode('keep');
        try {
          await writeFuseFile(fs, '/in', input);
          await writeFuseFile(fs, '/existing', original);
          let stderr = '', stdoutBytes = 0, checks = 0, reserved = 0;
          const result = await createFfmpegCommand().execute({
            command: 'ffmpeg', args: ['-v', 'error', '-y', ...inputArgs, '-i', '/in',
              option, filter, '-bitexact', '-f', format, output],
            fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
            stdin: (async function* () {})(),
            stdout: { async write(bytes: Uint8Array) { stdoutBytes += bytes.length; } },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
            checkBudget() { checks++; },
            memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
          });
          assert.equal(result.exitCode, index === 0 ? 218 : 234, stderr);
          assert.ok(stderr.includes(index === 0 ? 'A filtergraph has zero outputs' : '0 input(s)'), stderr);
          assert.equal(stdoutBytes, 0);
          assert.ok(checks > 0);
          assert.equal(reserved, 0);
          await assert.rejects(readFuseFile(fs, '/new'), { code: 'ENOENT' });
          assert.deepEqual(await readFuseFile(fs, '/existing'), original);
          assert.deepEqual(await readFuseFile(fs, '/in'), input);
        } finally { await fs.destroy(); }
      }
    });
  }
}
