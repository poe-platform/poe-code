import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createSoxCommand, preloadSoxWasm } from './index.js';

before(() => preloadSoxWasm(new URL('../dist/runtime/', import.meta.url)));

// SoX 14.4.2: mono PCM16 at 8000 Hz, [0,0,8000,0,0,0,0,0],
// fir coefficients 0.25, 0.50, 0.25 -> [0,2000,4000,2000,0,0,0,0].
const input = Buffer.from('524946463400000057415645666d74201000000001000100401f0000803e000002001000646174611000000000000000401f00000000000000000000', 'hex');
const expected = Buffer.from('524946463400000057415645666d74201000000001000100401f0000803e00000200100064617461100000000000d007a00fd0070000000000000000', 'hex');

for (const mode of ['omitted', 'dash', 'inline', 'new-output', 'input-limit', 'file-limit', 'memory', 'execution', 'cancel']) {
  test(`FIR coefficients: ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error(mode + ' refused');
    const previous = Uint8Array.of(1, 2, 3);
    let stderr = '', read = false, reserved = 0;
    try {
      await writeFuseFile(fs, '/in.wav', input);
      if (mode !== 'new-output') await writeFuseFile(fs, '/out.wav', previous);
      const args = mode === 'inline' ? ['0.25', '0.50', '0.25'] : mode === 'omitted' ? [] : ['-'];
      const limits = mode === 'input-limit' ? { maxInputBytes: input.length + 4 }
        : mode === 'file-limit' ? { maxFileBytes: 48 } : {};
      const result = createSoxCommand({ limits }).execute({
        command: 'sox', args: ['-D', 'in.wav', 'out.wav', 'fir', ...args], fs, cwd: '/', env: {}, signal: controller.signal,
        stdin: (async function* () {
          assert.notEqual(mode, 'inline');
          read = true;
          yield Buffer.from('0.2');
          if (mode === 'cancel') controller.abort(reason);
          yield Buffer.from('5\n0.50\n0.25\n');
        })(),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += Buffer.from(bytes); } },
        memoryBudget: { reserve(bytes) {
          assert.ok(bytes > 0);
          if (mode === 'memory') throw reason;
          reserved += bytes;
          return () => { reserved -= bytes; };
        } },
        checkBudget() { if (mode === 'execution' && read) throw reason; }
      });
      if (['memory', 'execution', 'cancel'].includes(mode)) await assert.rejects(async () => result, error => error === reason);
      else {
        const outcome = await result;
        assert.equal(outcome.exitCode, mode.endsWith('-limit') ? 1 : 0, stderr);
        if (mode.endsWith('-limit')) assert.match(stderr, /limit exceeded/);
        else assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.wav')), expected);
      }
      if (!['omitted', 'dash', 'inline', 'new-output'].includes(mode)) assert.deepEqual(await readFuseFile(fs, '/out.wav'), previous);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.wav')), input);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
