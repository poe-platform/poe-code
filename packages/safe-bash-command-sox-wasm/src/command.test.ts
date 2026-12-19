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
