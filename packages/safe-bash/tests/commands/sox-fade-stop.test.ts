import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { encodeWav } from '../../src/audio-ast.js';
import { createSoxCommand } from '../../src/commands/sox/index.js';

// SoX 14.4.2 fade.c: gains at positions 0, 1/4, 1/2, 3/4 and 1.
for (const [shape, gains] of [
  ['q', [0, 0.3826834323650898, 0.7071067811865476, 0.9238795325112867, 1]],
  ['h', [0, 0.1464466094067262, 0.5, 0.8535533905932737, 1]],
] as const) {
  for (const route of ['file', 'stdin']) {
    test(`bundled SoX fade ${shape} uses an exclusive stop through ${route}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(16).fill(0.5)] });
      let stderr = '';
      try {
        if (route === 'file') await writeFuseFile(fs, '/in.wav', input);
        const result = await createSoxCommand().execute({
          command: 'sox',
          args: ['-t', 'wav', route === 'file' ? '/in.wav' : '-',
            '-t', 'f64', '-L', '/out.raw', 'fade', shape, '4s', '16s', '4s'],
          fs, cwd: '/', env: {}, signal: AbortSignal.timeout(5000),
          stdin: (async function* () {
            if (route === 'stdin') {
              for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
            }
          })(),
          stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        const output = Buffer.from(await readFuseFile(fs, '/out.raw'));
        assert.equal(output.length, 16 * 8);
        const expected = [...gains.slice(0, 4), ...Array<number>(8).fill(1), ...gains.slice(1).reverse()];
        for (const [frame, gain] of expected.entries()) {
          // Upstream quantizes internally to signed 32-bit samples.
          assert.ok(Math.abs(output.readDoubleLE(frame * 8) - 0.5 * gain) <= 2 ** -30, `frame ${frame}`);
        }
      } finally { await fs.destroy(); }
    });
  }
}
