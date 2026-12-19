import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import type { CommandContext } from 'safe-bash-contracts';
import { createSoxCommand, preloadSoxWasm } from './index.js';

before(() => preloadSoxWasm(new URL('../dist/runtime/', import.meta.url)));

// PCM16 stereo, 8000 Hz: (.25, -.5), (.5, -.25), (-.25, .5), (-.5, .25).
const fixture = Buffer.from('UklGRjQAAABXQVZFZm10IBAAAAABAAIAQB8AAAB9AAAEABAAZGF0YRAAAAAAIADAAEAA4ADgAEAAwAAg', 'base64');

function wav(samples: number[], rate = 8000, channels = 2) {
  const bytes = Buffer.alloc(44 + samples.length * 2);
  fixture.copy(bytes, 0, 0, 44);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * channels * 2, 28);
  bytes.writeUInt16LE(channels * 2, 32);
  bytes.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((sample, index) => bytes.writeInt16LE(sample, 44 + index * 2));
  return bytes;
}

function decode(data: Uint8Array) {
  const bytes = Buffer.from(data);
  let rate = 0, channels = 0;
  let samples: number[] = [];
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(offset + 4);
    const tag = bytes.toString('ascii', offset, offset + 4);
    if (tag === 'fmt ') {
      channels = bytes.readUInt16LE(offset + 10);
      rate = bytes.readUInt32LE(offset + 12);
      assert.equal(bytes.readUInt16LE(offset + 22), 16);
    }
    if (tag === 'data') samples = Array.from({ length: size / 2 }, (_, index) => bytes.readInt16LE(offset + 8 + index * 2));
    offset += 8 + size + size % 2;
  }
  return { rate, channels, samples };
}

async function run(effects: string[], input = fixture, rate: number | null = 4000,
  context: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, '/in.wav', input);
  await writeFuseFile(fs, '/out.wav', previous);
  const stderr: Uint8Array[] = [];
  try {
    const result = await createSoxCommand().execute({
      command: 'sox', args: ['--buffer', '256', '/in.wav', ...(rate === null ? [] : ['-r', String(rate)]), '/out.wav', ...effects],
      fs, cwd: '/', env: {}, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      signal: AbortSignal.timeout(5000), ...context
    });
    const bytes = await readFuseFile(fs, '/out.wav');
    if (result.exitCode) assert.deepEqual(bytes, previous);
    return { ...result, bytes, stderr: Buffer.concat(stderr).toString() };
  } catch (error) {
    assert.deepEqual(await readFuseFile(fs, '/out.wav'), previous);
    throw error;
  } finally {
    assert.deepEqual(await readFuseFile(fs, '/in.wav'), new Uint8Array(input));
    await fs.destroy();
  }
}

for (const effects of [['trim', '0', '4s', 'downsample', '2'], ['downsample'], ['downsample', '2']]) {
  test(`selects exact stereo frames: ${effects.join(' ')}`, async () => {
    const result = await run(effects);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(decode(result.bytes), { rate: 4000, channels: 2, samples: [8192, -16384, -8192, 16384] });
  });
}

test('factor one is identity', async () => {
  const result = await run(['downsample', '1'], fixture, 8000);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(decode(result.bytes), decode(fixture));
});

test('retains upstream automatic output-rate conversion', async () => {
  const result = await run(['trim', '0', '4s', 'downsample', '2'], fixture, null);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(decode(result.bytes).rate, 8000);
});

test('retains the final even-index frame of an odd input', async () => {
  const result = await run(['downsample'], wav([8192, -16384, 16384, -8192, -8192, 16384, -16384, 8192, 4096, -4096]));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(decode(result.bytes), { rate: 4000, channels: 2, samples: [8192, -16384, -8192, 16384, 4096, -4096] });
});

test('preserves phase and the final selected frame across small buffers', async () => {
  const samples = Array.from({ length: 769 * 2 }, (_, index) => index * 17 % 32768);
  const result = await run(['downsample', '3'], wav(samples, 48000), 16000);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(decode(result.bytes), {
    rate: 16000, channels: 2, samples: samples.filter((_, index) => Math.floor(index / 2) % 3 === 0)
  });
});

test('accepts the maximum factor for mono audio', async () => {
  const result = await run(['downsample', '16384'], wav([8192, 100, -8192], 65536, 1), 4);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(decode(result.bytes), { rate: 4, channels: 1, samples: [8192] });
});

for (const factor of ['0', '-1', '1.5', '16385', 'NaN', 'Infinity', 'invalid']) {
  test(`rejects factor ${factor} before replacing output`, async () => {
    const result = await run(['downsample', factor]);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.match(result.stderr, /downsample/);
  });
}

test('rejects extra factors', async () => {
  const result = await run(['downsample', '2', '3']);
  assert.equal(result.exitCode, 1, result.stderr);
});

test('denies a tight memory budget before changing output', async () => {
  const reason = new Error('tight memory budget');
  await assert.rejects(run(['downsample'], fixture, 4000, {
    memoryBudget: { reserve() { throw reason; } }
  }), error => error === reason);
});

test('preserves cancellation and output', async () => {
  const controller = new AbortController();
  const reason = new Error('cancel downsample');
  await assert.rejects(run(['downsample'], fixture, 4000, {
    signal: controller.signal,
    inputBudget: { maxBytes: 1024, check() { controller.abort(reason); } }
  }), error => error === reason);
});
