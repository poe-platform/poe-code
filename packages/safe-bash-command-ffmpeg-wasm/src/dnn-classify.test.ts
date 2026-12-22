import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { createFfmpegCommand, preloadFfmpegWasm } from './index.js';
import fixture from './fixtures/dnn-classify.json' with { type: 'json' };

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded FFmpeg 7.0.2 / OpenVINO CPU 2024.6.0 outputs. Models deliberately
// produce fixed predictions; these check filter semantics, not model accuracy.
for (const recording of fixture.cases) {
  test(`dnn_classify ${recording.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const [width, height] = recording.args[recording.args.indexOf('-video_size') + 1]!.split('x').map(Number) as [number, number];
    const frames = Number(recording.name.split('/').at(-1));
    const input = Uint8Array.from({ length: width * height * frames * 3 }, (_, i) => (37 * i + 11) % 256);
    await writeFuseFile(fs, '/in', input);
    for (const [name, value] of Object.entries(fixture.models))
      await writeFuseFile(fs, '/' + name, Buffer.from(value, name.endsWith('.xml') ? 'utf8' : 'hex'));
    let stderr = '', reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: 'ffmpeg', args: recording.args, fs, cwd: '/', env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(reserved, 0);
    assert.ok(checks > 0);
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, '/out');
    assert.deepEqual(output, input);
    assert.equal(createHash('sha256').update(output).digest('hex'), recording.sha256);
    const metadata = stderr.split('\n').filter(line => line.includes('index: ') || line.includes('classify: ')).map(line => line.slice(line.indexOf(line.includes('index: ') ? 'index: ' : 'classify: ')).trim());
    assert.deepEqual(metadata, recording.metadata);
  });
}

const classifier = 'dnn_classify=model=/classify.xml:input=x:output=y:backend_configs=layout=nchw';
const detector = 'dnn_detect=model=/detect.xml:input=x:output=y:backend_configs=layout=nchw';
async function run(filter = `${detector},${classifier},showinfo`,
  model = fixture.models['classify.xml'], binary: Uint8Array | null = Buffer.from(fixture.models['classify.bin'], 'hex'),
  input = Uint8Array.from({ length: 768 }, (_, i) => (37 * i + 11) % 256),
  options: Parameters<typeof createFfmpegCommand>[0] = {}) {
  const fs = createMemoryFuseFileSystem();
  let stderr = '', reserved = 0;
  try {
    await writeFuseFile(fs, '/in', input);
    await writeFuseFile(fs, '/classify.xml', new TextEncoder().encode(model));
    if (binary) await writeFuseFile(fs, '/classify.bin', binary);
    await writeFuseFile(fs, '/detect.xml', new TextEncoder().encode(fixture.models['detect.xml']));
    await writeFuseFile(fs, '/detect.bin', Buffer.from(fixture.models['detect.bin'], 'hex'));
    await writeFuseFile(fs, '/labels', new TextEncoder().encode('zero\n\none  \r\ntwo\n'));
    const result = await createFfmpegCommand(options).execute({
      command: 'ffmpeg', args: ['-v', 'repeat+info', '-f', 'rawvideo', '-pixel_format', 'rgb24', '-video_size', '16x16',
        '-framerate', '4', '-i', '/in', '-vf', filter, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '/out'],
      fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.deepEqual(await readFuseFile(fs, '/in'), input);
    let output: Uint8Array = new Uint8Array();
    try { output = await readFuseFile(fs, '/out'); }
    catch (error) { assert.equal((error as { code: string }).code, 'ENOENT'); }
    return { ...result, stderr, output };
  } finally { assert.equal(reserved, 0); await fs.destroy(); }
}

test('dnn_classify evaluates the cropped box, leaving surrounding pixels unchanged', async () => {
  const binary = Buffer.from(fixture.models['classify.bin'], 'hex');
  binary.writeFloatLE(1 / 1024, 36);
  const input = Uint8Array.from({ length: 768 }, (_, i) => {
    const x = Math.floor(i / 3) % 16, y = Math.floor(i / 48);
    return x >= 4 && x < 12 && y >= 4 && y < 12 ? 25 : 240;
  });
  const result = await run(undefined, undefined, binary, input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, input);
  assert.ok(result.stderr.includes('classify:  label: 1, confidence: 7744/10000.'), result.stderr);
});

test('dnn_classify selects labels from model weights, including equal threshold scores', async () => {
  const binary = Buffer.from(fixture.models['classify.bin'], 'hex');
  binary.writeFloatLE(0.875, 8);
  const result = await run(`${detector},${classifier}:confidence=0.875:labels=/labels,showinfo`, undefined, binary);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stderr.includes('classify:  label: two, confidence: 8750/10000.'), result.stderr);
});

for (const target of ['1', 'other']) {
  test(`dnn_classify respects target=${target}`, async () => {
    const result = await run(`${detector},${classifier}:target=${target},showinfo`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr.includes('classify: '), target === '1');
    assert.ok(result.stderr.includes('label: 1, confidence: 8750/10000.'), result.stderr);
  });
}

test('dnn_classify retains four classifications and safely skips a fifth', async () => {
  const result = await run([detector, ...Array<string>(5).fill(classifier), 'showinfo'].join(','));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr.split('label: 1, confidence: 7500/10000.').length - 1, 4);
});

for (const [name, model, binary] of [
  ['malformed model without boxes', '<net>', Buffer.alloc(0)],
  ['missing weights without boxes', fixture.models['classify.xml'], null],
  ['output shape mismatch', fixture.models['classify.xml'].replace('shape="1, 1, 1, 3"', 'shape="1, 1, 1, 4"'), Buffer.from(fixture.models['classify.bin'], 'hex')],
  ['input port shape mismatch', fixture.models['classify.xml'].replace('<dim>16</dim>', '<dim>15</dim>'), Buffer.from(fixture.models['classify.bin'], 'hex')],
  ['wrong output precision', fixture.models['classify.xml'].replace('precision="FP32" names="y"', 'precision="I64" names="y"'), Buffer.from(fixture.models['classify.bin'], 'hex')],
] as const) {
  test(`dnn_classify rejects ${name}`, async () => {
    const result = await run(classifier, model, binary);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes('invalid or unsupported OpenVINO IR'), result.stderr);
    assert.equal(result.output.length, 0);
  });
}

for (const limits of [{ maxInputBytes: 768 }, { maxOperations: 5 }, { maxOutputBytes: 767 }]) {
  test(`dnn_classify honors ${JSON.stringify(limits)}`, async () => {
    const result = await run(undefined, undefined, undefined, undefined, { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes('limit exceeded'), result.stderr);
    assert.equal(result.output.length, 0);
  });
}

for (const stop of ['cancel', 'budget']) {
  test(`dnn_classify stops ongoing frames on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [name, value] of Object.entries(fixture.models))
      await writeFuseFile(fs, '/' + name, Buffer.from(value, name.endsWith('.xml') ? 'utf8' : 'hex'));
    const controller = new AbortController(), reason = new Error(`classification ${stop}`);
    let reserved = 0, written = 0;
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: 'ffmpeg', args: ['-v', 'error', '-f', 'lavfi', '-i', 'nullsrc=s=16x16,format=rgb24',
        '-vf', `${detector},${classifier}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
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

test('dnn_classify rejects confidence at the rounded integer-conversion boundary', async () => {
  const binary = Buffer.from(fixture.models['classify.bin'], 'hex');
  binary.writeFloatLE(Math.fround(2147483647 / 10000), 4);
  const result = await run(undefined, undefined, binary);
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.output.length, 0);
});
