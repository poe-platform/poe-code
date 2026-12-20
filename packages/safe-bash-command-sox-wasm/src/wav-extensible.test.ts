import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createSoxCommand, createSoxiCommand, preloadSoxWasm } from './index.js';

before(() => preloadSoxWasm(new URL('../dist/runtime/', import.meta.url)));

for (const [valid, container] of [[24, 32], [20, 24], [16, 32]] as const) {
  test(`extensible PCM preserves ${valid} valid bits in ${container}-bit containers`, async () => {
    const values = [-(2 ** (valid - 1)), 2 ** (valid - 1) - 1, -1, 0, 1, 17, -53, 193, -257, 1023, -4096, 8191, 3, -7];
    const source = Buffer.alloc(68 + values.length * container / 8);
    source.write('RIFF'); source.writeUInt32LE(source.length - 8, 4); source.write('WAVEfmt ', 8);
    source.writeUInt32LE(40, 16); source.writeUInt16LE(0xfffe, 20); source.writeUInt16LE(2, 22);
    source.writeUInt32LE(8000, 24); source.writeUInt32LE(8000 * container / 4, 28);
    source.writeUInt16LE(container / 4, 32); source.writeUInt16LE(container, 34);
    source.writeUInt16LE(22, 36); source.writeUInt16LE(valid, 38); source.writeUInt32LE(3, 40);
    Buffer.from('0100000000001000800000aa00389b71', 'hex').copy(source, 44);
    source.write('data', 60); source.writeUInt32LE(source.length - 68, 64);
    const expected = Buffer.alloc(values.length * 4);
    values.forEach((value, index) => {
      source.writeIntLE(value * 2 ** (container - valid), 68 + index * container / 8, container / 8);
      expected.writeInt32LE(value * 2 ** (32 - valid), index * 4);
    });
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const context = { fs, cwd: '/', env: {}, signal: AbortSignal.timeout(5000),
      stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } };
    try {
      await writeFuseFile(fs, '/source.wav', source);
      for (const piped of [false, true]) {
        stdout.length = stderr.length = 0;
        const result = await createSoxCommand().execute({ ...context, command: 'sox',
          args: ['-D', '-t', 'wav', piped ? '-' : '/source.wav', '-t', 'raw', '-e', 'signed-integer', '-b', '32', '-L', '-'],
          stdin: toByteSource(piped ? source : '') });
        assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
        assert.equal(Buffer.concat(stderr).length, 0);
        assert.deepEqual(Buffer.concat(stdout), expected, piped ? 'stdin samples' : 'file samples');
      }
      stdout.length = stderr.length = 0;
      const probe = await createSoxiCommand().execute({ ...context, command: 'soxi',
        args: ['-s', '/source.wav'], stdin: toByteSource('') });
      assert.equal(probe.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).length, 0);
      assert.equal(Buffer.concat(stdout).toString(), String(values.length / 2) + '\n');
      assert.ok(source.equals(await readFuseFile(fs, '/source.wav')));
    } finally { await fs.destroy(); }
  });
}

for (const valid of [0, 33]) test(`extensible PCM refuses invalid precision ${valid}`, async () => {
  const source = Buffer.alloc(76);
  source.write('RIFF'); source.writeUInt32LE(source.length - 8, 4); source.write('WAVEfmt ', 8);
  source.writeUInt32LE(40, 16); source.writeUInt16LE(0xfffe, 20); source.writeUInt16LE(2, 22);
  source.writeUInt32LE(8000, 24); source.writeUInt32LE(64000, 28);
  source.writeUInt16LE(8, 32); source.writeUInt16LE(32, 34);
  source.writeUInt16LE(22, 36); source.writeUInt16LE(valid, 38); source.writeUInt32LE(3, 40);
  Buffer.from('0100000000001000800000aa00389b71', 'hex').copy(source, 44);
  source.write('data', 60); source.writeUInt32LE(8, 64);
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, '/invalid.wav', source);
    const result = await createSoxCommand().execute({ command: 'sox', fs, cwd: '/', env: {},
      args: ['/invalid.wav', '-t', 'raw', '-b', '32', '-'], stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000) });
    assert.equal(result.exitCode, 2);
    assert.match(Buffer.concat(stderr).toString(), /padded samples/);
    assert.equal(Buffer.concat(stdout).length, 0);
  } finally { await fs.destroy(); }
});
