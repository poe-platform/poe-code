import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs';
import { createFfmpegCommand, preloadFfmpegWasm } from './index.js';
import cases from './fixtures/sr.json' with { type: 'json' };

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

// FFmpeg 7.0.2 / TensorFlow 2.15 recordings use this byte pattern and
// Placeholder -> ResizeNearestNeighbor, with a Const [height, width] tensor.
for (const recording of cases) {
  test(recording.name, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const [width, height] = recording.args[recording.args.indexOf('-video_size') + 1]!.split('x').map(Number) as [number, number];
    const frames = Number(recording.name.split('/').at(-1));
    const input = Uint8Array.from({ length: width * height * frames }, (_, i) => (37 * i + 19) % 256);
    await writeFuseFile(fs, '/in', input);
    await writeFuseFile(fs, '/m.pb', Buffer.from(recording.modelHex, 'hex'));
    let stderr = '';
    const result = await createFfmpegCommand().execute({
      command: 'ffmpeg', args: recording.args, fs, cwd: '/', env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const expected = Uint8Array.from({ length: width * height * frames * 4 }, (_, i) => {
      const frame = Math.floor(i / (width * height * 4));
      const pixel = i % (width * height * 4);
      return input[frame * width * height + Math.floor(pixel / (width * 2) / 2) * width + Math.floor(pixel % (width * 2) / 2)]!;
    });
    assert.deepEqual(await readFuseFile(fs, '/out'), expected);
    assert.equal(createHash('sha256').update(expected).digest('hex'), recording.sha256);
  });
}

// Small protobuf builders let admission tests change real tensor shapes and edges.
function scalar(id: number, value: number): Buffer {
  const bytes = [id * 8];
  do { const part = value % 128; value = Math.floor(value / 128); bytes.push(part + (value ? 128 : 0)); } while (value);
  return Buffer.from(bytes);
}
function message(id: number, ...values: (Buffer | string)[]): Buffer {
  const bytes = Buffer.concat(values.map(value => typeof value === 'string' ? Buffer.from(value) : value));
  return Buffer.concat([Buffer.from([id * 8 + 2]), scalar(0, bytes.length).subarray(1), bytes]);
}
function attribute(name: string, value: Buffer): Buffer { return message(5, message(1, name), message(2, value)); }
function resize(name: string, source: string, size: string): Buffer {
  return message(1, message(1, name), message(2, 'ResizeNearestNeighbor'), message(3, source), message(3, size), attribute('T', scalar(6, 1)));
}
function constant(name: string, width: number, height: number): Buffer {
  const sizes = Buffer.alloc(8); sizes.writeInt32LE(height); sizes.writeInt32LE(width, 4);
  return message(1, message(1, name), message(2, 'Const'), attribute('dtype', scalar(6, 3)),
    attribute('value', message(8, scalar(1, 3), message(2, message(2, scalar(1, 2))), message(4, sizes))));
}
const placeholder = Buffer.from(cases[0]!.modelHex, 'hex').subarray(0, 78);
const model = (width: number, height: number) => Buffer.concat([placeholder, constant('size', width, height), resize('y', 'x', 'size')]);

async function run(modelBytes: Uint8Array, filter = 'sr=model=/m.pb:input=x:output=y', limits: Parameters<typeof createFfmpegCommand>[0] = {}) {
  const fs = createMemoryFuseFileSystem();
  let stderr = '', reserved = 0;
  const chunks: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, '/in', Uint8Array.from({ length: 256 }, (_, i) => (37 * i + 19) % 256));
    await writeFuseFile(fs, '/m.pb', modelBytes);
    const result = await createFfmpegCommand(limits).execute({
      command: 'ffmpeg', args: ['-v', 'error', '-f', 'rawvideo', '-pixel_format', 'gray', '-video_size', '16x16',
        '-framerate', '4', '-i', '/in', '-vf', filter, '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'],
      fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write(bytes) { chunks.push(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(reserved, 0);
    return { ...result, stderr, output: Buffer.concat(chunks) };
  } finally { await fs.destroy(); }
}

test('sr follows named edges in shuffled graphs and keeps model dimensions with scale_factor=4', async () => {
  const graph = Buffer.concat([resize('y', 'middle:0', 'final'), constant('final', 32, 32),
    resize('middle', 'x:0', 'size'), placeholder, constant('size', 16, 16)]);
  const result = await run(graph, 'sr=model=/m.pb:input=x:output=y:scale_factor=4');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(createHash('sha256').update(result.output).digest('hex'), cases[0]!.sha256);
});

test('sr uses non-doubled dimensions from the model', async () => {
  const result = await run(model(8, 4));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.from(Array.from({ length: 32 }, (_, i) =>
    (37 * (Math.floor(i / 8) * 4 * 16 + i % 8 * 2) + 19) % 256)));
});

for (const [name, bytes, error] of [
  ['truncated protobuf', Buffer.from([10, 127, 1]), 'GraphDef'],
  ['overflowing varint', Buffer.from([10, ...Array<number>(10).fill(255)]), 'GraphDef'],
  ['oversized model', new Uint8Array(1024 * 1024 + 1), 'model must contain'],
  ['unsupported operation', message(1, message(1, 'y'), message(2, 'Conv2D')), 'unsupported graph operation Conv2D'],
  ['duplicate nodes', Buffer.concat([model(32, 32), placeholder]), 'GraphDef'],
  ['missing edge', Buffer.concat([placeholder, constant('size', 32, 32), resize('y', 'missing', 'size')]), 'GraphDef'],
  ['cycle', Buffer.concat([placeholder, constant('size', 32, 32), resize('y', 'y', 'size')]), 'GraphDef'],
  ['negative dimensions', model(-1, 32), 'GraphDef'],
  ['overflowing dimensions', model(2147483647, 32), 'GraphDef'],
  ['too many nodes', Buffer.concat(Array.from({ length: 129 }, (_, i) => constant(`size${i}`, 32, 32))), 'GraphDef'],
  ['unsupported coordinate mode', Buffer.concat([placeholder, constant('size', 32, 32),
    message(1, message(1, 'y'), message(2, 'ResizeNearestNeighbor'), message(3, 'x'), message(3, 'size'),
      attribute('T', scalar(6, 1)), attribute('align_corners', scalar(5, 1)))]), 'unsupported resize coordinate mode'],
  ['invalid input shape', Buffer.concat([
    message(1, message(1, 'x'), message(2, 'Placeholder'), attribute('dtype', scalar(6, 1)),
      attribute('shape', message(7, ...[1, 16, 16, 3].map(size => message(2, scalar(1, size)))))),
    constant('size', 32, 32), resize('y', 'x', 'size')]), 'GraphDef']
] as const) {
  test(`sr rejects ${name} without output`, async () => {
    const result = await run(bytes);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(error), result.stderr);
    assert.equal(result.output.length, 0);
  });
}

for (const filter of ['sr=model=/missing:input=x:output=y', 'sr=model=/m.pb:input=missing:output=y',
  'sr=model=/m.pb:input=x:output=missing']) {
  test(`sr rejects ${filter}`, async () => {
    const result = await run(model(32, 32), filter);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.output.length, 0);
  });
}

for (const intermediate of [false, true]) {
  test(`sr admits ${intermediate ? 'intermediate' : 'output'} tensor memory before writing`, async () => {
    const graph = intermediate ? Buffer.concat([placeholder, constant('large', 16000, 16000),
      resize('middle', 'x', 'large'), constant('small', 32, 32), resize('y', 'middle', 'small')]) : model(16000, 16000);
    const result = await run(graph, undefined, { limits: { memoryBytes: 64 * 1024 * 1024 } });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.output.length, 0);
    assert.ok(result.stderr.includes('memory') || result.stderr.includes('alloc'), result.stderr);
  });
}

test('sr charges model reads to the input budget', async () => {
  const result = await run(model(32, 32), undefined, { limits: { maxInputBytes: 256 } });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes('limit exceeded'), result.stderr);
  assert.equal(result.output.length, 0);
});

test('sr charges enlarged output to the output budget', async () => {
  const result = await run(model(32, 32), undefined, { limits: { maxOutputBytes: 1023 } });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes('limit exceeded'), result.stderr);
  assert.equal(result.output.length, 0);
});

for (const stop of ['cancel', 'budget']) {
  test(`sr stops ongoing processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, '/m.pb', model(32, 32));
    const controller = new AbortController(), reason = new Error(`sr ${stop}`);
    let reserved = 0, written = 0;
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: 'ffmpeg', args: ['-v', 'error', '-f', 'lavfi', '-i', 'nullsrc=s=16x16,format=gray',
        '-vf', 'sr=model=/m.pb:input=x:output=y', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'],
      fs, cwd: '/', env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) { written += bytes.length; if (stop === 'cancel') controller.abort(reason); } },
      checkBudget() { if (stop === 'budget' && written) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    }), error => error === reason);
    assert.ok(written > 0);
    assert.equal(reserved, 0);
  });
}

test('sr preserves three-frame timestamps and supports downstream filters', async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, '/in', new Uint8Array(16 * 16 * 3));
  await writeFuseFile(fs, '/m.pb', model(32, 32));
  let stdout = '', stderr = '';
  const result = await createFfmpegCommand().execute({
    command: 'ffmpeg', args: ['-v', 'error', '-f', 'rawvideo', '-pixel_format', 'gray', '-video_size', '16x16',
      '-framerate', '4', '-i', '/in', '-filter_complex', '[0:v]sr=model=/m.pb:input=x:output=y,hflip[out]',
      '-map', '[out]', '-pix_fmt', 'gray', '-bitexact', '-f', 'framecrc', 'pipe:1'],
    fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const lines = stdout.trim().split('\n');
  assert.ok(lines.includes('#dimensions 0: 32x32'), stdout);
  assert.ok(lines.includes('#tb 0: 1/4'), stdout);
  assert.deepEqual(lines.filter(line => !line.startsWith('#')).map(line => line.split(',').slice(0, 5).map(Number)),
    [0, 1, 2].map(pts => [0, pts, pts, 1, 1024]));
});

test('sr reserves worker memory before reading the model or allocating shared memory', async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error('sr memory refused');
  let allocations = 0;
  t.mock.method(globalThis, 'SharedArrayBuffer', new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(async () => createFfmpegCommand().execute({
    command: 'ffmpeg', args: cases[0]!.args, fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail('output after memory rejection'); } },
    stderr: { async write() { assert.fail('diagnostic after memory rejection'); } },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  }), error => error === reason);
  assert.equal(allocations, 0);
});
