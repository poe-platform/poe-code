import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createFfmpegCommand, preloadFfmpegWasm } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

// FFmpeg 7.0.2 reference: read-only measurements return EINVAL (234),
// unknown options return 8, and the bare filter preserves all PCM16 bytes.
for (const [filter, exitCode, diagnostic] of [
  ['replaygain=track_gain=1', 234, "Error applying option 'track_gain' to filter 'replaygain': Invalid argument"],
  ['replaygain=track_peak=1', 234, "Error applying option 'track_peak' to filter 'replaygain': Invalid argument"],
  ['replaygain=unknown=1', 8, "Error applying option 'unknown' to filter 'replaygain': Option not found"],
  ['replaygain', 0, '']
] as const) {
  test(`${filter} matches native status, diagnostics and audio`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.alloc(1025 * 16), expected = Buffer.alloc(1025 * 4);
    for (let frame = 0; frame < 1025; frame++) {
      input.writeDoubleLE((frame % 7 - 3) / 16, frame * 16);
      input.writeDoubleLE((frame % 11 - 5) / 32, frame * 16 + 8);
      expected.writeInt16LE((frame % 7 - 3) * 2048, frame * 4);
      expected.writeInt16LE((frame % 11 - 5) * 1024, frame * 4 + 2);
    }
    try {
      await writeFuseFile(fs, '/in', input);
      await writeFuseFile(fs, '/out', new TextEncoder().encode('keep'));
      for (const output of ['/out', 'pipe:1']) {
        let stderr = '';
        const chunks: Uint8Array[] = [];
        const result = await createFfmpegCommand().execute({
          command: 'ffmpeg', args: ['-v', 'error', '-y', '-f', 'f64le', '-ar', '48000', '-ac', '2',
            '-i', '/in', '-af', filter, '-f', 's16le', output],
          fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(),
          stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, exitCode, stderr);
        const stdout = Buffer.concat(chunks);
        if (exitCode) {
          assert.ok(stderr.includes(diagnostic), stderr);
          assert.equal(stdout.length, 0);
          assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'keep');
        } else {
          assert.equal(stderr, '');
          assert.deepEqual(output === 'pipe:1' ? stdout : Buffer.from(await readFuseFile(fs, '/out')), expected);
        }
      }
    } finally { await fs.destroy(); }
  });
}
