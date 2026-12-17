import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { chunks, run } from '../tests/helpers.js';

// Lzip v1: 4 KiB dictionary, raw LZMA1 payload, CRC32 and size trailer.
const lzip = Buffer.from('4c5a4950010c00341949ee8de9148a6a3e85ea81aa9ffffdee7000284db3210b000000000000002f00000000000000', 'hex');
const plain = Buffer.from('hello lzip\n');

test('alone is the legacy LZMA format synonym', async () => {
  const legacy = await run('xz', ['-0c', '--format=lzma'], chunks(plain));
  assert.equal(legacy.exitCode, 0, legacy.stderr);
  for (const flags of [['--format=alone'], ['--format', 'alone'], ['-Falone'], ['-F', 'alone']]) {
    const encoded = await run('xz', ['-0c', ...flags], chunks(plain));
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    assert.deepEqual(encoded.stdout, legacy.stdout);
    const decoded = await run('xz', ['-dc', ...flags], chunks(legacy.stdout));
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.deepEqual(decoded.stdout, plain);
  }
});

test('lzip decodes explicitly and automatically, including forced stdout and concatenation', async () => {
  for (const flags of [[], ['--format=lzip'], ['--format', 'lzip'], ['-Flzip'], ['-F', 'lzip'], ['-f'], ['-f', '--format=lzip']]) {
    const decoded = await run('xz', ['-dc', ...flags], chunks(...Array.from(lzip, byte => Uint8Array.of(byte))));
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.deepEqual(decoded.stdout, plain);
  }
  const concatenated = await run('xz', ['-dc', '--format=lzip'], chunks(lzip, lzip));
  assert.equal(concatenated.exitCode, 0, concatenated.stderr);
  assert.deepEqual(concatenated.stdout, Buffer.concat([plain, plain]));
  const checked = await run('xz', ['-t', '--format=lzip'], chunks(lzip));
  assert.equal(checked.exitCode, 0, checked.stderr);
  assert.equal(checked.stdout.length, 0);
});

test('lzip rejects encoding, other formats, corruption and excessive decoder memory', async () => {
  const encoded = await run('xz', ['-c', '--format=lzip'], chunks(plain));
  assert.equal(encoded.exitCode, 2);
  assert.equal(encoded.stdout.length, 0);
  const xz = await run('xz', ['-c'], chunks(plain));
  assert.equal(xz.exitCode, 0, xz.stderr);
  const rejected = await run('xz', ['-dc', '--format=lzip'], chunks(xz.stdout));
  assert.equal(rejected.exitCode, 1);
  assert.equal(rejected.stdout.length, 0);
  const corrupt = Buffer.from(lzip);
  corrupt[corrupt.length - 20]! ^= 1;
  for (const input of [corrupt, lzip.subarray(0, -1)]) {
    const failure = await run('xz', ['-dcf', '--format=lzip'], chunks(input));
    assert.equal(failure.exitCode, 1);
  }
  const limited = await run('xz', ['-dc', '--format=lzip', '--memlimit-decompress=1KiB'], chunks(lzip));
  assert.equal(limited.exitCode, 1);
});

test('lzip file decoding recognizes its suffix and preserves files on failure', async () => {
  const { fs } = await run('xz', ['-dc'], chunks(lzip));
  for (const flags of [[], ['--format=lzip']]) {
    await writeFuseFile(fs, '/sample.lz', lzip);
    const result = await run('unxz', ['-kf', ...flags, '/sample.lz'], chunks(), { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/sample')), plain);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/sample.lz')), lzip);
  }
  const broken = lzip.subarray(0, -1);
  await writeFuseFile(fs, '/sample.lz', broken);
  const failed = await run('unxz', ['-f', '--format=lzip', '/sample.lz'], chunks(), { fs });
  assert.equal(failed.exitCode, 1);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, '/sample')), plain);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, '/sample.lz')), broken);
});
