import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import type { CommandContext } from 'safe-bash-contracts';
import { createFfmpegCommand, preloadFfmpegWasm, type FfmpegCommandsOptions } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded TensorFlow 2.15 GraphDef fixtures; no native TensorFlow dependency.
const placeholder = '0a4c0a0178120b506c616365686f6c6465722a0b0a056474797065120230012a2d0a05736861706512243a2212020801120b08ffffffffffffffffff01120b08ffffffffffffffffff0112020803';
const models = {
  Square: Buffer.from(placeholder + '0a170a017912065371756172651a01782a070a015412023001', 'hex'),
  Identity: Buffer.from(placeholder + '0a190a017912084964656e746974791a01782a070a015412023001', 'hex')
};

async function run(model = models.Square, width = 16, height = 16, frames = 1,
  filter = 'derain=model=/m.pb:input=x:output=y', options?: FfmpegCommandsOptions,
  signal = AbortSignal.timeout(10000), overrides: Partial<CommandContext> = {}) {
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
      memoryBudget: { reserve(bytes) { reserved += bytes; peak = Math.max(peak, reserved); return () => { reserved -= bytes; }; } },
      ...overrides
    });
    assert.deepEqual(await readFuseFile(fs, '/in'), input);
    assert.deepEqual(await readFuseFile(fs, '/m.pb'), new Uint8Array(model));
    let bytes: Uint8Array = new Uint8Array();
    try { bytes = await readFuseFile(fs, '/out'); }
    catch (error) { assert.equal((error as { code: string }).code, 'ENOENT'); }
    return { ...result, stderr, bytes, input, peak, checks };
  } finally { assert.equal(reserved, 0); await fs.destroy(); }
}

function message(tag: number, bytes: Uint8Array | string): Buffer {
  const value = Buffer.from(bytes), length = [];
  for (let remaining = value.length; ; remaining >>>= 7) {
    length.push((remaining & 127) | (remaining > 127 ? 128 : 0));
    if (remaining <= 127) break;
  }
  return Buffer.concat([Buffer.from([tag * 8 + 2, ...length]), value]);
}

function unary(name: string, operation: string, input: string) {
  return message(1, Buffer.concat([message(1, name), message(2, operation), message(3, input),
    Buffer.from('2a070a015412023001', 'hex')]));
}

test('derain checks fixed NHWC dimensions against the admitted frame', async () => {
  const model = Buffer.concat([message(1, Buffer.concat([
    message(1, 'x'), message(2, 'Placeholder'), Buffer.from('2a0b0a05647479706512023001', 'hex'),
    message(5, Buffer.concat([message(1, 'shape'), message(2, message(7,
      Buffer.concat([1, 16, 16, 3].map(size => message(2, Buffer.from([8, size]))))))]))
  ])), unary('y', 'Identity', 'x')]);
  const valid = await run(model);
  assert.equal(valid.exitCode, 0, valid.stderr);
  assert.deepEqual(valid.bytes, valid.input);
  const invalid = await run(model, 32, 16);
  assert.notEqual(invalid.exitCode, 0);
  assert.ok(invalid.stderr.includes('model shape does not match RGB24 frame'), invalid.stderr);
  assert.equal(invalid.bytes.length, 0);
});

test('derain resolves named tensors and out-of-order chains without intermediate rounding', async () => {
  const model = Buffer.concat([unary('result', 'Square', 'middle:0'), Buffer.from(placeholder, 'hex'),
    unary('middle', 'Identity', 'squared'), unary('squared', 'Square', 'x:0')]);
  const result = await run(model, 16, 16, 1, 'hflip,derain=model=/m.pb:input=x:output=result,vflip');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.bytes, result.input.map((_, i) => {
    const v = result.input[(255 - Math.floor(i / 3)) * 3 + i % 3]! / 255;
    return Math.round(v ** 4 * 255);
  }));
});

const wrongType = Buffer.from(models.Square);
wrongType[30] = 2;
const wrongShape = Buffer.from(models.Square);
wrongShape[77] = 4;
for (const [name, model] of [
  ['empty', Buffer.alloc(0)],
  ['truncated', models.Square.subarray(0, -1)],
  ['overflowing varint', Buffer.from('0affffffffffffffffff02', 'hex')],
  ['oversized model', Buffer.alloc(65537)],
  ['unsupported operation', Buffer.concat([Buffer.from(placeholder, 'hex'), unary('y', 'Relu', 'x')])],
  ['wrong dtype', wrongType],
  ['wrong RGB shape', wrongShape],
  ['cycle', Buffer.concat([Buffer.from(placeholder, 'hex'), unary('y', 'Square', 'y')])],
  ['missing edge', Buffer.concat([Buffer.from(placeholder, 'hex'), unary('y', 'Square', 'missing')])],
  ['control edge', Buffer.concat([Buffer.from(placeholder, 'hex'), unary('y', 'Identity', '^x')])],
  ['nonzero tensor port', Buffer.concat([Buffer.from(placeholder, 'hex'), unary('y', 'Identity', 'x:1')])],
  ['duplicate node', Buffer.concat([models.Square, unary('y', 'Identity', 'x')])],
  ['node limit', Buffer.concat([Buffer.from(placeholder, 'hex'), unary('y', 'Square', 'x'),
    ...Array.from({ length: 127 }, (_, i) => unary(`n${i}`, 'Identity', 'x'))])]
] as const) {
  test(`derain rejects ${name}`, async () => {
    const result = await run(model);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes('derain: invalid or unsupported model/tensors'), result.stderr);
    assert.equal(result.bytes.length, 0);
  });
}

for (const filter of ['derain=model=/m.pb:input=missing:output=y',
  'derain=model=/m.pb:input=x:output=missing', 'derain=model=/m.pb:input=x:output=y:unknown=1',
  'derain=model=/missing.pb:input=x:output=y']) {
  test(`derain rejects invalid options: ${filter}`, async () => {
    const result = await run(models.Square, 16, 16, 1, filter);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.bytes.length, 0);
  });
}

test('derain admits the model and input together', async () => {
  const result = await run(models.Square, 16, 16, 1, undefined, { limits: { maxInputBytes: 768 } });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.ok(result.stderr.includes('input limit exceeded'), result.stderr);
  assert.equal(result.bytes.length, 0);
});

test('derain output respects file admission', async () => {
  const result = await run(models.Square, 16, 16, 1, undefined, { limits: { maxFileBytes: 767 } });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.ok(result.stderr.includes('file write limit exceeded'), result.stderr);
  assert.equal(result.bytes.length, 0);
});

test('derain model, lookup and frames fit inside the admitted Wasm memory', async () => {
  const result = await run(models.Square, 32, 32, 3, undefined, { limits: { memoryBytes: 64 * 1024 * 1024 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.peak, 64 * 1024 * 1024 + 2 * 65536);
});

test('derain preserves memory admission rejection', async () => {
  const reason = new Error('no tensor memory');
  await assert.rejects(run(models.Square, 16, 16, 1, undefined, undefined, undefined,
    { memoryBudget: { reserve() { throw reason; } } }), error => error === reason);
});

test('derain cancels during virtual model reading and releases admission', async () => {
  const abort = new AbortController(), reason = new Error('stop model processing');
  let charged = 0;
  await assert.rejects(run(models.Square, 16, 16, 1, undefined, undefined, abort.signal,
    { inputBudget: { maxBytes: 4096, check(bytes) {
      charged = bytes;
      if (bytes > 768) abort.abort(reason);
    } } }), error => error === reason);
  assert.ok(charged > 768);
});

test('derain propagates owner CPU cancellation', async () => {
  const reason = new Error('CPU budget exhausted');
  let checks = 0;
  await assert.rejects(run(models.Square, 16, 16, 1, undefined, undefined, undefined,
    { checkBudget() { if (++checks === 10) throw reason; } }), error => error === reason);
  assert.equal(checks, 10);
});

// Independently calculated bytes agree with two FFmpeg 7.0.2 CPU reference runs.
for (const operation of ['Square', 'Identity'] as const) {
  for (const [width, height] of [[16, 16], [32, 16], [32, 32]] as const) {
    for (const frames of [1, 3]) {
      test(`derain ${operation}: RGB24 ${width}x${height}, ${frames} frames`, async () => {
        const result = await run(models[operation], width, height, frames);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, '');
        assert.deepEqual(result.bytes, result.input.map(v => operation === 'Square' ? Math.round(v * v / 255) : v));
        assert.ok(result.checks > 0);
        assert.ok(result.peak > 0);
      });
    }
  }
}
