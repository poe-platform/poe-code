import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { isCleanDiff } from './clean-diff.js';
import { runner } from '../tests/support.js';

async function indexedFile(name: string) {
  const fs = createMemoryFuseFileSystem();
  const blob = Buffer.from('blob 8\0original');
  const oid = createHash('sha1').update(blob).digest();
  const path = Buffer.from(name);
  // One stage-zero DIRC v2 entry, padded to eight bytes, with a valid checksum.
  const index = Buffer.alloc(12 + Math.ceil((62 + path.length + 1) / 8) * 8 + 20);
  index.write('DIRC');
  index.writeUInt32BE(2, 4);
  index.writeUInt32BE(1, 8);
  index.writeUInt32BE(0o100644, 12 + 24);
  index.writeUInt32BE(8, 12 + 36);
  oid.copy(index, 12 + 40);
  index.writeUInt16BE(path.length, 12 + 60);
  path.copy(index, 12 + 62);
  createHash('sha1').update(index.subarray(0, -20)).digest().copy(index, index.length - 20);
  const hex = oid.toString('hex');
  await mkdirFusePath(fs, `/repo/.git/objects/${hex.slice(0, 2)}`, { recursive: true });
  await writeFuseFile(fs, `/repo/.git/objects/${hex.slice(0, 2)}/${hex.slice(2)}`, deflateSync(blob));
  await writeFuseFile(fs, '/repo/.git/HEAD', Buffer.from('ref: refs/heads/main\n'));
  await writeFuseFile(fs, '/repo/.git/index', index);
  return fs;
}

for (const [name, decoy] of [
  ['\uFEFFtracked', 'original'],
  ['\uFEFFtracked', 'changed'],
  ['\uFEFFtracked', undefined],
  ['tracked', undefined],
] as const) {
  test(`clean diff checks exact index filename ${JSON.stringify(name)}, decoy=${decoy}`, async () => {
    const fs = await indexedFile(name);
    if (decoy !== undefined) await writeFuseFile(fs, '/repo/tracked', Buffer.from(decoy));
    const signal = new AbortController().signal;
    await writeFuseFile(fs, `/repo/${name}`, Buffer.from('changed'));
    assert.equal(await isCleanDiff(fs, '/repo', ['diff', '--exit-code'], signal), false);
    await writeFuseFile(fs, `/repo/${name}`, Buffer.from('original'));
    assert.equal(await isCleanDiff(fs, '/repo', ['diff', '--exit-code'], signal), true);
  });
}

for (const option of ['--stat', '--exit-code']) {
  test(`default Git ${option} dispatch detects changes to a U+FEFF index filename`, async () => {
    const fs = await indexedFile('\uFEFFtracked');
    await writeFuseFile(fs, '/repo/tracked', Buffer.from('original'));
    await writeFuseFile(fs, '/repo/\uFEFFtracked', Buffer.from('changed'));
    const run = runner(fs);
    const changed = await run(['diff', option]);
    assert.equal(changed.exitCode, option === '--exit-code' ? 1 : 0, changed.stderr);
    assert.equal(changed.stderr, '');
    assert.ok(changed.stdout.includes('tracked'), changed.stdout);
    await writeFuseFile(fs, '/repo/\uFEFFtracked', Buffer.from('original'));
    assert.deepEqual(await run(['diff', option]), { exitCode: 0, stdout: '', stderr: '' });
  });
}
