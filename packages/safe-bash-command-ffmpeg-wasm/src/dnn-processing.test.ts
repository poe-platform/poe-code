import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { createFfmpegCommand, preloadFfmpegWasm, type FfmpegCommandsOptions } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded TensorFlow 2.15 GraphDef fixtures; no native TensorFlow dependency.
const placeholder = '0a4c0a0178120b506c616365686f6c6465722a0b0a056474797065120230012a2d0a05736861706512243a2212020801120b08ffffffffffffffffff01120b08ffffffffffffffffff0112020803';
const models = {
  Square: Buffer.from(placeholder + '0a170a017912065371756172651a01782a070a015412023001', 'hex'),
  Identity: Buffer.from(placeholder + '0a190a017912084964656e746974791a01782a070a015412023001', 'hex')
};

async function run(model = models.Square, width = 16, height = 16, frames = 1,
  filter = 'dnn_processing=model=/m.pb:input=x:output=y', options?: FfmpegCommandsOptions,
  signal = AbortSignal.timeout(10000)) {
  const fs = createMemoryFuseFileSystem();
  const input = Uint8Array.from({ length: width * height * 3 * frames }, (_, i) => (37 * i + 19) % 256);
  let stderr = '', reserved = 0, peak = 0, checks = 0;
  try {
    await writeFuseFile(fs, '/in', input);
    await writeFuseFile(fs, '/m.pb', model);
    const result = await createFfmpegCommand(options).execute({
      command: 'ffmpeg', args: ['-v', 'error', '-f', 'rawvideo', '-pixel_format', 'rgb24',
        '-video_size', `${width}x${height}`, '-framerate', '4', '-i', '/in', '-vf', filter,
        '-pix_fmt', 'rgb24', '-bitexact', '-f', 'rawvideo', '/out'],
      fs, cwd: '/', env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; peak = Math.max(peak, reserved); return () => { reserved -= bytes; }; } }
    });
    assert.deepEqual(await readFuseFile(fs, '/in'), input);
    assert.deepEqual(await readFuseFile(fs, '/m.pb'), new Uint8Array(model));
    let bytes: Uint8Array = new Uint8Array();
    try { bytes = await readFuseFile(fs, '/out'); }
    catch (error) { assert.equal((error as { code: string }).code, 'ENOENT'); }
    return { ...result, stderr, bytes, input, peak, checks };
  } finally { assert.equal(reserved, 0); await fs.destroy(); }
}

// The shared GraphDef implementation has its full matrix in derain.test.ts.
for (const operation of ['Square', 'Identity'] as const) {
  test(`dnn_processing applies the named ${operation} output`, async () => {
    const result = await run(models[operation], 32, 16, 3);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.deepEqual(result.bytes, result.input.map(v => operation === 'Square' ? Math.round(v * v / 255) : v));
    assert.ok(result.checks > 0);
    assert.ok(result.peak > 0);
  });
}

for (const filter of ['dnn_processing=model=/m.pb:input=missing:output=y',
  'dnn_processing=model=/m.pb:input=x:output=missing',
  'dnn_processing=model=/missing.pb:input=x:output=y']) {
  test(`dnn_processing rejects invalid tensors or models: ${filter}`, async () => {
    const result = await run(models.Square, 16, 16, 1, filter);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.bytes.length, 0);
  });
}

test('dnn_processing rejects unsupported graph operations explicitly', async () => {
  const model = Buffer.from(models.Square.toString('hex').replace('537175617265', '436f6e763244'), 'hex');
  const result = await run(model);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes('dnn_processing: unsupported'), result.stderr);
  assert.ok(result.stderr.includes('only float32 Placeholder, Square and Identity are supported'), result.stderr);
  assert.equal(result.bytes.length, 0);
});
