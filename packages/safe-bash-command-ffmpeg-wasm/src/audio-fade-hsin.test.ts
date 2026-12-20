import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createFfmpegCommand, preloadFfmpegWasm } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded FFmpeg 7.0.2 PCM16 results, identical with default and scalar CPU
// profiles. The nearby controls straddle each half-integer rounding boundary.
for (const [progress, sample, expected] of [
  [21, 0.016680990222520394, 101],
  [21, 0.16459124835324312, 1001],
  [9, 0.04279029240166753, 101],
  [9, 0.4222116043376358, 1001],
] as const) {
  for (const packetized of [false, true]) {
    for (const offset of [-1, 0, 1]) {
      test(`hsin PCM16 ${progress}/29 at ${expected}, packetized=${packetized}, offset=${offset}`, async () => {
        const fs = createMemoryFuseFileSystem();
        const errors: Uint8Array[] = [];
        const frame = 47 - progress + (packetized ? 3 : 0);
        const input = Buffer.alloc(64 * 2 * 8);
        const value = sample + offset * 2 ** -38;
        input.writeDoubleLE(value, frame * 16);
        input.writeDoubleLE(-value, frame * 16 + 8);
        const reference = Buffer.alloc(64 * 2 * 2);
        const pcm = expected + (offset > 0 ? 1 : 0);
        reference.writeInt16LE(pcm, frame * 4);
        reference.writeInt16LE(-pcm, frame * 4 + 2);
        try {
          await writeFuseFile(fs, '/in', input);
          const result = await createFfmpegCommand().execute({
            command: 'ffmpeg', args: ['-v', 'error', '-y', '-f', 'f64le', '-ar', '11025', '-ac', '2', '-i', '/in',
              '-af', (packetized ? 'asetnsamples=n=7:p=0,asetpts=PTS-3,' : '') +
                'aformat=sample_fmts=dblp,afade=t=in:ss=6:ns=17:c=qsin:silence=0.75:unity=0.25,' +
                'afade=t=out:ss=18:ns=29:c=hsin:silence=0.125:unity=0.875', '-f', 's16le', '/out'],
            fs, cwd: '/', env: {}, stdin: toByteSource(''),
            stdout: { async write() {} },
            stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } },
            signal: AbortSignal.timeout(10000),
          });
          assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
          assert.equal(Buffer.concat(errors).toString(), '');
          assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out')), reference);
        } finally { await fs.destroy(); }
      });
    }
  }
}
