import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import type { CommandContext } from 'safe-bash-contracts';
import { createFfmpegCommand, preloadFfmpegWasm, type FfmpegCommandsOptions } from './index.js';
import recorded from './fixtures/detect.json' with { type: 'json' };

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));
const xml = await readFile(new URL('./fixtures/detect.xml', import.meta.url), 'utf8');
const weights = Buffer.from(recorded.weights, 'hex');

async function run(fixture = recorded.cases[0]!, model = xml, binary: Uint8Array | null = weights,
  options?: FfmpegCommandsOptions, overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  const input = Uint8Array.from({ length: fixture.bytes }, (_, i) => (37 * i + 11) % 256);
  let stderr = '', reserved = 0, peak = 0, checks = 0;
  try {
    await writeFuseFile(fs, '/in', input);
    await writeFuseFile(fs, '/detect.xml', new TextEncoder().encode(model));
    if (binary) await writeFuseFile(fs, '/detect.bin', binary);
    const result = await createFfmpegCommand(options).execute({
      command: 'ffmpeg', args: ['-v', 'info', '-f', 'rawvideo', '-pixel_format', 'rgb24',
        '-video_size', fixture.size, '-framerate', '4', '-i', '/in', '-vf', fixture.filter,
        '-pix_fmt', 'rgb24', '-f', 'rawvideo', '/out'],
      fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; peak = Math.max(peak, reserved); return () => { reserved -= bytes; }; } },
      ...overrides
    });
    assert.deepEqual(await readFuseFile(fs, '/in'), input);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/detect.xml')), model);
    if (binary) assert.deepEqual(await readFuseFile(fs, '/detect.bin'), new Uint8Array(binary));
    let bytes: Uint8Array = new Uint8Array();
    try { bytes = await readFuseFile(fs, '/out'); }
    catch (error) { assert.equal((error as { code: string }).code, 'ENOENT'); }
    const metadata = stderr.split('\n').filter(line => line.includes('index: ')).map(line => line.slice(line.indexOf('index: ')).trim());
    return { ...result, stderr, metadata, bytes, input, peak, checks };
  } finally { assert.equal(reserved, 0); await fs.destroy(); }
}

// FFmpeg 7.0.2 / OpenVINO CPU 2024.6.0 recordings, confirmed by two executions.
for (const fixture of recorded.cases) {
  test(`dnn_detect ${fixture.size}, ${fixture.bytes} bytes: ${fixture.filter}`, async () => {
    const result = await run(fixture);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.bytes, result.input);
    assert.deepEqual(result.metadata, fixture.metadata);
    assert.ok(result.checks > 0);
    assert.ok(result.peak > 0);
  });
}

for (const [name, model, binary] of [
  ['empty XML', '', weights],
  ['truncated XML', xml.slice(0, -20), weights],
  ['oversized XML', ' '.repeat(1024 * 1024 + 1), weights],
  ['DTD', xml.replace('<net ', '<!DOCTYPE net [<!ENTITY x "expanded">]><net '), weights],
  ['wrong root', xml.replace('<net ', '<other ').replace('</net>', '</other>'), weights],
  ['unsupported opset', xml.replace('version="opset1"', 'version="opset99"'), weights],
  ['missing operation data', xml.replace('<data keep_dims="true" />', ''), weights],
  ['nested layer inside dimension', xml.replace('<dim>16</dim>', '<dim><layer id="9" type="Const" /></dim>'), weights],
  ['unsupported operation', xml.replace('type="Multiply"', 'type="Convolution"'), weights],
  ['oversized tensor', xml.replaceAll('<dim>16</dim>', '<dim>65536</dim>'), weights],
  ['duplicate layer', xml.replace('id="7" name="Result', 'id="0" name="Result'), weights],
  ['missing edge', xml.replace('from-layer="0"', 'from-layer="999"'), weights],
  ['cycle', xml.replace('from-layer="3" from-port="2" to-layer="5"', 'from-layer="5" from-port="2" to-layer="5"'), weights],
  ['bad port', xml.replace('from-port="0" to-layer="3"', 'from-port="1" to-layer="3"'), weights],
  ['bad reduction shape', xml.replace('keep_dims="true"', 'keep_dims="false"'), weights],
  ['truncated weights', xml, weights.subarray(0, -1)],
  ['missing weights', xml, null],
  ['weight offset overflow', xml.replace('offset="0"', 'offset="9999999999"'), weights],
  ['invalid SSD shape', xml.replaceAll('<dim>7</dim>', '<dim>6</dim>'), weights],
  ['nonfinite weights', xml, Buffer.from('0000c07f' + recorded.weights.slice(8), 'hex')],
] as const) {
  test(`dnn_detect rejects ${name}`, async () => {
    const result = await run(undefined, model, binary);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes('invalid or unsupported OpenVINO IR'), result.stderr);
    assert.equal(result.bytes.length, 0);
  });
}

for (const option of ['input=missing', 'output=missing', 'backend_configs=layout=nhwc', 'model=/missing.xml']) {
  test(`dnn_detect rejects ${option}`, async () => {
    const fixture = recorded.cases[0]!;
    const fields = fixture.filter.split(',')[0]!.split(':');
    const key = option.split('=')[0]!;
    const filter = fields.map(field => field.startsWith(key + '=') ? option : field).join(':') + ',showinfo';
    const result = await run({ ...fixture, filter: key === 'model' ? filter.replace('model=/detect.xml', 'model=/missing.xml') : filter });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.bytes.length, 0);
  });
}

test('dnn_detect keeps boxes in a chained graph and includes equal-confidence detections', async () => {
  const fixture = recorded.cases[0]!;
  const result = await run({ ...fixture, filter: 'hflip,' + fixture.filter.replace(',showinfo', ':confidence=0.875,vflip,showinfo') });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.metadata, fixture.metadata);
  assert.deepEqual(result.bytes, result.input.map((_, i) => result.input[(255 - Math.floor(i / 3)) * 3 + i % 3]!));
});

test('dnn_detect uses binary weights for class, confidence and coordinates', async () => {
  const binary = Buffer.from(weights);
  [0, 3, 0.75, 0.125, 0.25, 0.5, 0.875].forEach((value, i) => binary.writeFloatLE(value, i * 4));
  const result = await run(undefined, undefined, binary);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.metadata, ['index: 0,\tregion: (2, 4) -> (8, 14), label: 3, confidence: 7500/10000.']);
});

test('dnn_detect emits multiple SSD proposals and applies the threshold to each', async () => {
  const model = xml.replaceAll('<dim>1</dim>\n\t\t\t\t\t<dim>7</dim>', '<dim>2</dim>\n\t\t\t\t\t<dim>7</dim>')
    .replace('shape="1, 1, 1, 7"', 'shape="1, 1, 2, 7"').replace('size="28"', 'size="56"')
    .replace('offset="28"', 'offset="56"').replace('offset="52"', 'offset="80"');
  const second = Buffer.alloc(28);
  [0, 2, 0.75, 0, 0.125, 0.5, 0.625].forEach((value, i) => second.writeFloatLE(value, i * 4));
  const binary = Buffer.concat([weights.subarray(0, 28), second, weights.subarray(28)]);
  const result = await run(undefined, model, binary);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.bytes, result.input);
  assert.deepEqual(result.metadata, [...recorded.cases[0]!.metadata,
    'index: 1,\tregion: (0, 2) -> (8, 10), label: 2, confidence: 7500/10000.']);
  const fixture = recorded.cases[0]!;
  const filtered = await run({ ...fixture, filter: fixture.filter.replace(',showinfo', ':confidence=0.8,showinfo') }, model, binary);
  assert.equal(filtered.exitCode, 0, filtered.stderr);
  assert.deepEqual(filtered.metadata, fixture.metadata);
});

test('dnn_detect evaluates image-dependent arithmetic instead of replaying constants', async () => {
  const binary = Buffer.from(weights);
  binary.writeFloatLE(1 / 4096, 52);
  const result = await run(undefined, undefined, binary);
  assert.equal(result.exitCode, 0, result.stderr);
  // This input contains every byte value three times: mean = 127.5.
  assert.deepEqual(result.metadata, ['index: 0,\tregion: (4, 4) -> (12, 12), label: 1, confidence: 9061/10000.']);
});

test('dnn_detect leaves no side data when all detections are below threshold', async () => {
  const result = await run(recorded.cases[3]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(!result.stderr.includes('source: /detect.xml'), result.stderr);
});

test('dnn_detect follows native SSD confidence selection even for negative image ids', async () => {
  const binary = Buffer.from(weights);
  binary.writeFloatLE(-1, 0);
  const result = await run(undefined, undefined, binary);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.metadata, recorded.cases[0]!.metadata);
});

test('dnn_detect admits the model, weights and input together', async () => {
  const result = await run(undefined, undefined, undefined, { limits: { maxInputBytes: 768 } });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.ok(result.stderr.includes('input limit exceeded'), result.stderr);
  assert.equal(result.bytes.length, 0);
});

test('dnn_detect rejects oversized graph frames before scaling allocates their storage', async () => {
  const fixture = recorded.cases[0]!;
  const result = await run({ ...fixture, filter: 'scale=4096:4096,' + fixture.filter });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes('frame pixel limit exceeded'), result.stderr);
  assert.equal(result.bytes.length, 0);
});

test('dnn_detect tensors and frames fit in the admitted Wasm memory', async () => {
  const result = await run(undefined, undefined, undefined, { limits: { memoryBytes: 64 * 1024 * 1024 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.peak, 64 * 1024 * 1024 + 2 * 65536);
});

test('dnn_detect propagates owner CPU cancellation', async () => {
  const reason = new Error('CPU budget exhausted');
  let checks = 0;
  await assert.rejects(run(undefined, undefined, undefined, undefined,
    { checkBudget() { if (++checks === 10) throw reason; } }), error => error === reason);
  assert.equal(checks, 10);
});

test('dnn_detect preserves memory admission rejection', async () => {
  const reason = new Error('no model memory');
  await assert.rejects(run(undefined, undefined, undefined, undefined,
    { memoryBudget: { reserve() { throw reason; } } }), error => error === reason);
});

test('dnn_detect output respects file admission', async () => {
  const result = await run(undefined, undefined, undefined, { limits: { maxFileBytes: 767 } });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.ok(result.stderr.includes('file write limit exceeded'), result.stderr);
  assert.equal(result.bytes.length, 0);
});

test('dnn_detect cancels while reading virtual model files', async () => {
  const abort = new AbortController(), reason = new Error('stop inference');
  let charged = 0;
  await assert.rejects(run(undefined, undefined, undefined, undefined,
    { signal: abort.signal, inputBudget: { maxBytes: 65536, check(bytes) {
      charged = bytes;
      if (bytes > 768) abort.abort(reason);
    } } }), error => error === reason);
  assert.ok(charged > 768);
});
