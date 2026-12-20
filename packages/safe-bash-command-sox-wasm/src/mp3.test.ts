import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource, type CommandContext, type CommandDefinition } from 'safe-bash-contracts';
import { createSoxCommand, createSoxiCommand, preloadSoxWasm } from './index.js';

before(() => preloadSoxWasm(new URL('../dist/runtime/', import.meta.url)));

// FFmpeg/libmp3lame 64 kbit/s: 22050 stereo frames at 44100 Hz,
// left 440 Hz/amplitude 12000 and right 997 Hz/amplitude 9000.
const reference = readFileSync(new URL('./fixtures/stereo-44100.mp3', import.meta.url));

async function run(command: CommandDefinition, args: string[], fs: ReturnType<typeof createMemoryFuseFileSystem>, context: Partial<CommandContext> = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await command.execute({ command: command.name, args, fs, cwd: '/', env: {},
    stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, ...context });
  return { exitCode: result.exitCode, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

function checkStereo(pcm: Buffer) {
  assert.equal(pcm.length % 4, 0);
  // MPEG frames include encoder delay/padding; do not claim gapless decoding.
  assert.ok(pcm.length / 4 >= 22050 && pcm.length / 4 <= 26000, String(pcm.length / 4));
  for (const [channel, frequency, minimum, maximum] of [[0, 440, 10000, 13000], [1, 997, 7500, 10000]] as const) {
    let real = 0, imaginary = 0, otherReal = 0, otherImaginary = 0;
    const other = channel === 0 ? 997 : 440;
    for (let index = 4096; index < 12288; index++) {
      const sample = pcm.readInt16LE(index * 4 + channel * 2);
      real += sample * Math.cos(2 * Math.PI * frequency * index / 44100);
      imaginary += sample * Math.sin(2 * Math.PI * frequency * index / 44100);
      otherReal += sample * Math.cos(2 * Math.PI * other * index / 44100);
      otherImaginary += sample * Math.sin(2 * Math.PI * other * index / 44100);
    }
    const amplitude = 2 * Math.hypot(real, imaginary) / 8192;
    assert.ok(amplitude >= minimum && amplitude <= maximum, `channel ${channel}: ${amplitude}`);
    assert.ok(2 * Math.hypot(otherReal, otherImaginary) / 8192 < 500, `channel ${channel} was mixed or swapped`);
  }
}

test('SoX decodes an independently encoded MP3 with the correct rate and stereo channels', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/reference.mp3', reference);
    for (const [flag, expected] of [['-r', '44100\n'], ['-c', '2\n']] as const) {
      const info = await run(createSoxiCommand(), [flag, '/reference.mp3'], fs);
      assert.equal(info.exitCode, 0, info.stderr);
      assert.equal(info.stdout.toString(), expected);
    }
    const decoded = await run(createSoxCommand(), ['-D', '/reference.mp3', '-t', 's16', '-'], fs);
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.equal(decoded.stderr, '');
    checkStereo(decoded.stdout);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/reference.mp3')), reference);
  } finally { await fs.destroy(); }
});

test('SoX decodes fragmented MP3 stdin past a large ID3 tag without changing decoded samples', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    // Compare streams: seekable files use SoX's millisecond-rounded duration.
    const direct = await run(createSoxCommand(), ['-D', '-t', 'mp3', '-', '-t', 's16', '-'], fs, {
      stdin: toByteSource(reference)
    });
    assert.equal(direct.exitCode, 0, direct.stderr);
    const size = 70000;
    const tag = Buffer.alloc(size + 10);
    tag.set([73, 68, 51, 4, 0, 0, (size >> 21) & 127, (size >> 14) & 127, (size >> 7) & 127, size & 127]);
    const tagged = Buffer.concat([tag, reference]);
    async function* fragments() {
      for (let offset = 0; offset < tagged.length; offset += 4093) yield tagged.subarray(offset, offset + 4093);
    }
    const decoded = await run(createSoxCommand(), ['-D', '-t', 'mp3', '-', '-t', 's16', '-'], fs, { stdin: fragments() });
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.equal(decoded.stderr, '');
    assert.deepEqual(decoded.stdout, direct.stdout);
  } finally { await fs.destroy(); }
});

for (const quality of ['128', '-4']) {
  test(`SoX encodes stereo MP3 at quality ${quality} and decodes its audio`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const pcm = Buffer.alloc(22050 * 4);
      for (let index = 0; index < 22050; index++) {
        pcm.writeInt16LE(Math.round(12000 * Math.sin(2 * Math.PI * 440 * index / 44100)), index * 4);
        pcm.writeInt16LE(Math.round(9000 * Math.sin(2 * Math.PI * 997 * index / 44100)), index * 4 + 2);
      }
      await writeFuseFile(fs, '/source.raw', pcm);
      const encoded = await run(createSoxCommand(), ['-D', '-r', '44100', '-c', '2', '-t', 's16', '/source.raw', '-C', quality, '/encoded.mp3'], fs);
      assert.equal(encoded.exitCode, 0, encoded.stderr);
      assert.equal(encoded.stderr, '');
      const decoded = await run(createSoxCommand(), ['-D', '/encoded.mp3', '-t', 's16', '-'], fs);
      assert.equal(decoded.exitCode, 0, decoded.stderr);
      checkStereo(decoded.stdout);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/source.raw')), pcm);
    } finally { await fs.destroy(); }
  });
}

test('SoX rejects invalid MP3 and recovers without modifying the source', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const invalid = Buffer.from('ID3\x04\0\0\0\0\0\0not an MPEG frame');
    await writeFuseFile(fs, '/invalid.mp3', invalid);
    const failed = await run(createSoxCommand(), ['/invalid.mp3', '/bad.wav'], fs);
    assert.notEqual(failed.exitCode, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/invalid.mp3')), invalid);
    await writeFuseFile(fs, '/reference.mp3', reference);
    const recovered = await run(createSoxCommand(), ['-D', '/reference.mp3', '-t', 's16', '-'], fs);
    assert.equal(recovered.exitCode, 0, recovered.stderr);
    checkStereo(recovered.stdout);
  } finally { await fs.destroy(); }
});

test('SoX writes binary MP3 stdout and preserves a rejected output write', async () => {
  const fs = createMemoryFuseFileSystem();
  const reason = new Error('MP3 output consumer closed');
  try {
    await writeFuseFile(fs, '/reference.mp3', reference);
    const args = ['-D', '/reference.mp3', '-C', '128', '-t', 'mp3', '-'];
    await assert.rejects(run(createSoxCommand(), args, fs, {
      stdout: { async write() { throw reason; } }
    }), error => error === reason);
    const encoded = await run(createSoxCommand(), args, fs);
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    assert.equal(encoded.stderr, '');
    assert.ok(encoded.stdout.length > 1000);
    const decoded = await run(createSoxCommand(), ['-D', '-t', 'mp3', '-', '-t', 's16', '-'], fs, {
      stdin: toByteSource(encoded.stdout)
    });
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    checkStereo(decoded.stdout);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/reference.mp3')), reference);
  } finally { await fs.destroy(); }
});
