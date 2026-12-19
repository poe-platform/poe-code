import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource, type ByteSource, type CommandDefinition } from 'safe-bash-contracts';
import { createSoxCommand, createSoxiCommand, preloadSoxWasm } from './index.js';

before(() => preloadSoxWasm(new URL('../dist/runtime/', import.meta.url)));

async function run(command: CommandDefinition, args: string[], fs: ReturnType<typeof createMemoryFuseFileSystem>, stdin: ByteSource = toByteSource('')) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await command.execute({ command: command.name, args, fs, cwd: '/', env: {}, stdin,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000) });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

for (const [format, samples] of [['wav', 4], ['aiff', 4], ['flac', 4], ['wav', 4096]] as const) {
  test(`SoX detects piped ${format} and retains all ${samples} PCM samples`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const pcm = Uint8Array.from({ length: samples }, (_, index) => (index * 31 + (index >> 8)) % 256);
      await writeFuseFile(fs, '/input.raw', pcm);
      const encoded = await run(createSoxCommand(), ['-D', '-r', '8000', '-c', '1', '-t', 'u8', '/input.raw', `/input.${format}`], fs);
      assert.equal(encoded.exitCode, 0, encoded.stderr);
      const audio = await readFuseFile(fs, `/input.${format}`);
      const info = await run(createSoxiCommand(), ['-s', '-'], fs, toByteSource(audio));
      assert.equal(info.exitCode, 0, info.stderr);
      assert.equal(info.stdout.toString().trim(), String(samples));
      async function* fragments() {
        for (let offset = 0; offset < audio.length; offset += 7) yield audio.subarray(offset, offset + 7);
      }
      const decoded = await run(createSoxCommand(), ['-D', '-', '-t', 'u8', '-'], fs, fragments());
      assert.equal(decoded.exitCode, 0, decoded.stderr);
      assert.deepEqual(decoded.stdout, Buffer.from(pcm));
      assert.deepEqual(await readFuseFile(fs, `/input.${format}`), audio);
    } finally { await fs.destroy(); }
  });
}

test('SoX rejects an unknown stdin header and recovers on the next command', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const invalid = await run(createSoxiCommand(), ['-t', '-'], fs, toByteSource('not audio'));
    assert.notEqual(invalid.exitCode, 0);
    assert.match(invalid.stderr, /can't determine type/);
    const recovered = await run(createSoxCommand(), ['--version'], fs);
    assert.equal(recovered.exitCode, 0, recovered.stderr);
  } finally { await fs.destroy(); }
});

test('SoX rejects a read error within the detection prefix and removes partial output', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const pcm = Uint8Array.from({ length: 4096 }, (_, index) => (index * 31 + (index >> 8)) % 256);
    await writeFuseFile(fs, '/input.raw', pcm);
    const encoded = await run(createSoxCommand(), ['-D', '-r', '8000', '-c', '1', '-t', 'u8', '/input.raw', '/input.wav'], fs);
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    const audio = await readFuseFile(fs, '/input.wav');
    async function* brokenInput() {
      yield audio.subarray(0, 100);
      throw new Error('input read failed');
    }
    const failed = await run(createSoxCommand(), ['-D', '-', '/failed.wav'], fs, brokenInput());
    assert.notEqual(failed.exitCode, 0, failed.stderr);
    assert.match(failed.stderr, /I\/O error/);
    await assert.rejects(readFuseFile(fs, '/failed.wav'), { code: 'ENOENT' });
    assert.deepEqual(await readFuseFile(fs, '/input.wav'), audio);
    const recovered = await run(createSoxCommand(), ['-D', '-', '-t', 'u8', '-'], fs, toByteSource(audio));
    assert.equal(recovered.exitCode, 0, recovered.stderr);
    assert.deepEqual(recovered.stdout, Buffer.from(pcm));
  } finally { await fs.destroy(); }
});
