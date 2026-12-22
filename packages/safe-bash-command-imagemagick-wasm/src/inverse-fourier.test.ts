import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixture from './fixtures/inverse-fourier.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

for (const entry of fixture.cases) test(`reconstructs ${entry.name} in the bundled runtime`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = '', live = 0, peak = 0, checkpoints = 0;
  try {
    for (const [path, hex] of Object.entries(entry.files)) await writeFuseFile(fs, path, Buffer.from(hex, 'hex'));
    const result = await createMagickCommand().execute({
      command: 'magick', args: entry.args, fs, cwd: '/', env: {}, stdin: toByteSource(''),
      stdout: { async write() { assert.fail('unexpected stdout'); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, signal: AbortSignal.timeout(5000),
      checkBudget() { checkpoints++; },
      memoryBudget: { reserve(bytes) { live += bytes; peak = Math.max(peak, live); return () => { live -= bytes; }; } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    const raw = Buffer.from(await readFuseFile(fs, '/out.raw')), expected = Buffer.from(entry.outputs['/out.raw'], 'hex');
    assert.equal(raw.length, expected.length);
    for (let i = 0; i < raw.length / 4; i++) {
      assert.ok(Math.abs(raw.readFloatBE(i * 4) - expected.readFloatBE(i * 4)) < 1e-8, `reference sample ${i}`);
      assert.ok(Math.abs(raw.readFloatBE(i * 4) - (i === entry.size[0]! + 1 ? entry.amplitude : 0)) < 1e-8, `impulse sample ${i}`);
    }
    assert.equal(Buffer.from(await readFuseFile(fs, '/out.meta')).toString('hex'), entry.outputs['/out.meta']);
    assert.ok(checkpoints > 0);
    assert.ok(peak > 0);
    assert.equal(live, 0);
  } finally { await fs.destroy(); }
});

for (const refusal of ['memory', 'cpu', 'cancel'] as const) test(`inverse Fourier preserves output on ${refusal} refusal`, async () => {
  const fs = createMemoryFuseFileSystem(), entry = fixture.cases[0]!;
  const original = new TextEncoder().encode('KEEP'), controller = new AbortController(), reason = new Error(refusal);
  let entered = false, live = 0;
  try {
    for (const [path, hex] of Object.entries(entry.files)) await writeFuseFile(fs, path, Buffer.from(hex, 'hex'));
    await writeFuseFile(fs, '/out.raw', original);
    await assert.rejects(async () => createMagickCommand().execute({
      command: 'magick', args: [...entry.args.slice(0, 2), '-print', 'transform', ...entry.args.slice(2)],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: controller.signal,
      stdout: { async write() { entered = true; if (refusal === 'cancel') controller.abort(reason); } },
      stderr: { async write() {} },
      checkBudget() { if (entered && refusal === 'cpu') throw reason; },
      memoryBudget: { reserve(bytes) {
        if (refusal === 'memory') throw reason;
        live += bytes; return () => { live -= bytes; };
      } },
    }), error => error === reason);
    assert.equal(live, 0);
    assert.deepEqual(await readFuseFile(fs, '/out.raw'), original);
    if (refusal !== 'memory') assert.ok(entered);
  } finally { await fs.destroy(); }
});

for (const option of ['-ift', '+ift']) test(`${option} validates the pair before publishing`, async () => {
  const fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode('KEEP');
  let stderr = '';
  try {
    await writeFuseFile(fs, '/out.raw', original);
    const result = await createMagickCommand().execute({
      command: 'magick', args: ['xc:black', option, 'gray:/out.raw'], fs, cwd: '/', env: {}, stdin: toByteSource(''),
      signal: AbortSignal.timeout(5000), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes('image sequence is required'), stderr);
    assert.deepEqual(await readFuseFile(fs, '/out.raw'), original);
  } finally { await fs.destroy(); }
});
