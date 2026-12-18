import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

// Small SHA-1 version-2 pair, without invoking a native Git executable.
const body = Buffer.from('5041434b0000000200000000', 'hex');
const packHash = createHash('sha1').update(body).digest();
const pack = Buffer.concat([body, packHash]);
const indexBody = Buffer.concat([Buffer.from('ff744f6300000002', 'hex'), Buffer.alloc(1024), packHash]);
const index = Buffer.concat([indexBody, createHash('sha1').update(indexBody).digest()]);

test('published Git WASM verifies the index and corresponding pack', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', { recursive: true });
  const run = runner(fs);
  await writeFuseFile(fs, '/repo/test.idx', index);
  const missing = await run(['verify-pack', 'test.idx']);
  assert.notEqual(missing.exitCode, 0, JSON.stringify(missing));
  assert.ok(missing.stderr.includes('test.idx'));
  assert.ok(!missing.stdout.includes(': ok'));
  await writeFuseFile(fs, '/repo/test.pack', pack);
  const valid = await run(['verify-pack', 'test.idx']);
  assert.equal(valid.exitCode, 0, valid.stderr);
  assert.equal(valid.stderr, '');
  await writeFuseFile(fs, '/repo/test.idx', new Uint8Array([0x78]));
  const malformed = await run(['verify-pack', 'test.idx']);
  assert.notEqual(malformed.exitCode, 0, JSON.stringify(malformed));
  assert.ok(malformed.stderr.includes('test.idx'));
  assert.ok(!malformed.stdout.includes(': ok'));
  await writeFuseFile(fs, '/repo/test.idx', index);
  const corruptPack = Buffer.from(pack);
  corruptPack[corruptPack.length - 1] ^= 1;
  await writeFuseFile(fs, '/repo/test.pack', corruptPack);
  const corrupt = await run(['verify-pack', 'test.idx']);
  assert.notEqual(corrupt.exitCode, 0, JSON.stringify(corrupt));
  assert.ok(corrupt.stderr.includes('test.idx'));
  assert.ok(!corrupt.stdout.includes(': ok'));
});
