import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createSoxCommand, preloadSoxWasm } from './index.js';

before(() => preloadSoxWasm(new URL('../dist/runtime/', import.meta.url)));

// SoX 14.4.2, mono PCM16 at 8000 Hz: [0,0,8000,0,...] filtered
// with [.25,.5,.25] yields [0,2000,4000,2000,0,...], including the tail.
function impulse(frames: number) {
  const wav = Buffer.alloc(44 + frames * 2);
  Buffer.from('524946463400000057415645666d74201000000001000100401f0000803e0000020010006461746110000000', 'hex').copy(wav);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(frames * 2, 40);
  wav.writeInt16LE(8000, 48);
  return wav;
}

for (const previousBytes of [65536, 65537]) {
  test(`FIR replaces ${previousBytes} bytes and preserves output on failure`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = impulse(8000), previous = Buffer.alloc(previousBytes, 0x5a);
    let stderr = '', reserved = 0, publications = 0;
    try {
      await writeFuseFile(fs, '/in.wav', input);
      await writeFuseFile(fs, '/out.raw', previous);
      await writeFuseFile(fs, '/invalid.txt', Buffer.from('not coefficients'));
      const publish = fs.publish!.bind(fs);
      fs.publish = async (...args) => { publications++; return publish(...args); };
      const context = {
        command: 'sox', fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes: Uint8Array) { stderr += Buffer.from(bytes); } },
        memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } }
      };
      const args = ['-R', '-D', 'in.wav', '-t', 's16', 'out.raw'];
      for (const failure of ['missing-coefficients', 'invalid-filter', 'file-budget']) {
        stderr = '';
        const effect = failure === 'missing-coefficients' ? ['fir', 'missing.txt']
          : failure === 'invalid-filter' ? ['fir', 'invalid.txt'] : ['fir', '.25', '.5', '.25'];
        const result = await createSoxCommand({ limits: failure === 'file-budget' ? { maxFileBytes: previousBytes + 100 } : {} })
          .execute({ ...context, args: [...args, ...effect, ...(failure === 'file-budget' ? ['pad', '0', '10'] : [])] });
        assert.notEqual(result.exitCode, 0, failure);
        if (failure === 'file-budget') assert.match(stderr, /limit exceeded/);
        else assert.match(stderr, /FAIL fir/);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')), previous);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.wav')), input);
        assert.equal(publications, 0);
        assert.equal(reserved, 0);
      }
      for (const effect of [['fir', '.25', '.5', '.25'], ['gain', '-6']]) {
        await writeFuseFile(fs, '/out.raw', previous);
        publications = 0;
        stderr = '';
        const result = await createSoxCommand().execute({ ...context, args: [...args, ...effect] });
        assert.equal(result.exitCode, 0, stderr);
        const expected = Buffer.alloc(16000);
        if (effect[0] === 'fir') {
          expected.writeInt16LE(2000, 2); expected.writeInt16LE(4000, 4); expected.writeInt16LE(2000, 6);
          assert.equal(publications, 1);
        } else expected.writeInt16LE(4009, 4);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.wav')), input);
        assert.equal(reserved, 0);
      }
    } finally { await fs.destroy(); }
  });
}

test('FIR can repeatedly replace its own output above 64 KiB', async () => {
  const fs = createMemoryFuseFileSystem();
  const input = impulse(40000), expected = Buffer.alloc(80000);
  expected.writeInt16LE(2000, 2); expected.writeInt16LE(4000, 4); expected.writeInt16LE(2000, 6);
  try {
    await writeFuseFile(fs, '/in.wav', input);
    for (let run = 0; run < 3; run++) {
      let stderr = '';
      const result = await createSoxCommand().execute({
        command: 'sox', args: ['-R', '-D', 'in.wav', '-t', 's16', 'out.raw', 'fir', '.25', '.5', '.25'],
        fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += Buffer.from(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.wav')), input);
    }
  } finally { await fs.destroy(); }
});
