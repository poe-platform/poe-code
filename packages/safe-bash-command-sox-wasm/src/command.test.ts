import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource, type CommandDefinition } from 'safe-bash-contracts';
import { createSoxCommand, createSoxiCommand, preloadSoxWasm } from './index.js';

before(() => preloadSoxWasm(new URL('../dist/runtime/', import.meta.url)));

async function run(command: CommandDefinition, args: string[], fs: ReturnType<typeof createMemoryFuseFileSystem>, stdin = '') {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await command.execute({ command: command.name, args, fs, cwd: '/', env: {}, stdin: toByteSource(stdin),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000) });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

test('SoX reports the upstream version', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(createSoxCommand(), ['--version'], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'sox:      SoX v14.4.2\n');
  } finally { await fs.destroy(); }
});

test('SoX synthesizes and trims virtual audio; soxi reads the result', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const generated = await run(createSoxCommand(), ['-r', '8000', '-n', '/tone.wav', 'synth', '0.1', 'sine', '440'], fs);
    assert.equal(generated.exitCode, 0, generated.stderr);
    const trimmed = await run(createSoxCommand(), ['/tone.wav', '/clip.wav', 'trim', '0', '0.05'], fs);
    assert.equal(trimmed.exitCode, 0, trimmed.stderr);
    assert.equal(new TextDecoder().decode((await readFuseFile(fs, '/clip.wav')).slice(0, 4)), 'RIFF');
    const info = await run(createSoxiCommand(), ['-s', '/clip.wav'], fs);
    assert.equal(info.exitCode, 0, info.stderr);
    assert.equal(info.stdout.trim(), '400');
    await writeFuseFile(fs, '/broken.wav', new Uint8Array([1, 2, 3]));
    assert.notEqual((await run(createSoxCommand(), ['/broken.wav', '/bad.wav'], fs)).exitCode, 0);
  } finally { await fs.destroy(); }
});

test('SoX encodes FLAC and decodes it back to PCM', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const encoded = await run(createSoxCommand(), ['-r', '8000', '-n', '/tone.flac', 'synth', '0.01', 'sine', '440'], fs);
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    assert.equal(new TextDecoder().decode((await readFuseFile(fs, '/tone.flac')).slice(0, 4)), 'fLaC');
    const decoded = await run(createSoxCommand(), ['/tone.flac', '-t', 's16', '-'], fs);
    assert.equal(decoded.exitCode, 0, decoded.stderr);
  } finally { await fs.destroy(); }
});

test('SoX writes a PNG spectrogram through the virtual filesystem', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const generated = await run(createSoxCommand(), ['-r', '8000', '-n', '/tone.wav', 'synth', '0.1', 'sine', '440'], fs);
    assert.equal(generated.exitCode, 0, generated.stderr);
    const result = await run(createSoxCommand(), ['/tone.wav', '-n',
      'spectrogram', '-x', '100', '-y', '64', '-r', '-o', '/spectrum.png'], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    const png = Buffer.from(await readFuseFile(fs, '/spectrum.png'));
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.equal(png.readUInt32BE(16), 100);
    assert.equal(png.readUInt32BE(20), 64);
    assert.equal((await run(createSoxiCommand(), ['-s', '/tone.wav'], fs)).stdout.trim(), '800');
  } finally { await fs.destroy(); }
});

test('SoX reverse uses temporary storage in the supplied virtual filesystem', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const samples = Uint8Array.of(1, 2, 3, 4);
    await writeFuseFile(fs, '/input.raw', samples);
    const result = await run(createSoxCommand(), ['-r', '8000', '-c', '1', '-t', 'u8', '/input.raw',
      '-t', 'u8', '/output.raw', 'reverse'], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, '/output.raw'), Uint8Array.of(4, 3, 2, 1));
  } finally { await fs.destroy(); }
});

// Persistent filesystems pay for every write. Count calls instead of timing a slow backend.
test('SoX batches synthesis and normalization writes without changing PCM', async t => {
  const fs = createMemoryFuseFileSystem();
  assert.ok(fs.write);
  const writes = t.mock.fn(fs.write.bind(fs));
  fs.write = writes;
  try {
    const synth = ['-D', '-n', '-r', '48000', '-c', '2', '-b', '16', '-e', 'signed-integer'];
    const effect = ['synth', '2', 'sine', '440', 'gain', '-24'];
    const generated = await run(createSoxCommand(), [...synth, '/tone.wav', ...effect], fs);
    assert.equal(generated.exitCode, 0, generated.stderr);
    const tone = await readFuseFile(fs, '/tone.wav');
    assert.equal(tone.length, 384044);
    assert.ok(writes.mock.callCount() <= 16, `synthesis used ${writes.mock.callCount()} filesystem writes`);
    writes.mock.resetCalls();
    const normalized = await run(createSoxCommand(), ['-D', '/tone.wav', '/normalized.wav', 'norm', '-3'], fs);
    assert.equal(normalized.exitCode, 0, normalized.stderr);
    assert.ok(writes.mock.callCount() <= 32, `normalization used ${writes.mock.callCount()} filesystem writes`);
    const audio = Buffer.from(await readFuseFile(fs, '/normalized.wav'));
    assert.equal(audio.length, 384044);
    let peak = 0;
    for (let offset = 44; offset < audio.length; offset += 2) peak = Math.max(peak, Math.abs(audio.readInt16LE(offset)));
    assert.ok(Math.abs(20 * Math.log10(peak / 32768) + 3) < 0.01);
    assert.deepEqual(await readFuseFile(fs, '/tone.wav'), tone);
    const reference = await run(createSoxCommand(), ['--buffer', '8192', ...synth, '/reference.wav', ...effect], fs);
    assert.equal(reference.exitCode, 0, reference.stderr);
    assert.deepEqual(await readFuseFile(fs, '/reference.wav'), tone);
    const referenceNorm = await run(createSoxCommand(), ['--buffer', '8192', '-D', '/tone.wav', '/reference-norm.wav', 'norm', '-3'], fs);
    assert.equal(referenceNorm.exitCode, 0, referenceNorm.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/reference-norm.wav')), audio);
  } finally { await fs.destroy(); }
});
