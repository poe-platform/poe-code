import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { deflateSync, inflateSync } from 'node:zlib';
import type { CommandContext } from 'safe-bash-contracts';
import { createGitCommand } from './index.js';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('published Git maintenance checks objects and preserves packed files', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', { recursive: true });
  const run = runner(fs);
  assert.equal((await run(['init'])).exitCode, 0);
  await writeFuseFile(fs, '/repo/file', new TextEncoder().encode('hello'));
  assert.equal((await run(['add', '.'])).exitCode, 0);
  assert.equal((await run(['commit', '-m', 'first'])).exitCode, 0);
  const oid = (await run(['rev-parse', 'HEAD:file'])).stdout.trim();
  assert.equal((await run(['fsck'])).exitCode, 0);
  // Recorded native Git 2.56.1 output for a valid committed repository.
  const quiet = await run(['fsck', '--no-progress']);
  assert.equal(quiet.exitCode, 0, quiet.stderr);
  assert.equal(quiet.stdout, '');
  assert.equal(quiet.stderr, '');
  for (const command of ['gc', 'repack']) {
    const result = await run([command]);
    assert.equal(result.exitCode, 0, result.stderr);
    const shown = await run(['show', 'HEAD:file']);
    assert.equal(shown.exitCode, 0, shown.stderr);
    assert.equal(shown.stdout, 'hello');
  }
  const dir = `/repo/.git/objects/${oid.slice(0, 2)}`;
  await mkdirFusePath(fs, dir, { recursive: true });
  await writeFuseFile(fs, `${dir}/${oid.slice(2)}`, new TextEncoder().encode('corrupt'));
  for (const command of ['fsck', 'gc', 'repack']) {
    const result = await run([command]);
    assert.notEqual(result.exitCode, 0, JSON.stringify(result));
    assert.ok(result.stderr.includes(oid), result.stderr);
    assert.equal(result.stdout, '');
  }
  const corrupt = await run(['fsck', '--no-progress']);
  assert.equal(corrupt.exitCode, 1, corrupt.stderr);
  assert.ok(corrupt.stderr.includes(oid), corrupt.stderr);
  assert.equal(corrupt.stdout, '');
});

// A version-2 pack containing one binary blob, built from the Git wire format.
test('published Git unpacks binary stdin and rejects a bad pack checksum', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', { recursive: true });
  const run = runner(fs);
  assert.equal((await run(['init'])).exitCode, 0);
  const payload = Buffer.from([0, 255, 10]);
  const wrapped = Buffer.concat([Buffer.from('blob 3\0'), payload]);
  const oid = createHash('sha1').update(wrapped).digest('hex');
  const body = Buffer.concat([Buffer.from('5041434b000000020000000133', 'hex'), deflateSync(payload)]);
  const pack = Buffer.concat([body, createHash('sha1').update(body).digest()]);
  const corrupt = Buffer.from(pack);
  corrupt[corrupt.length - 1] ^= 1;
  const command = createGitCommand();
  const objectPath = `/repo/.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}`;
  for (const [input, expected] of [[corrupt, 128], [pack, 0]] as const) {
    let stdout = '', stderr = '';
    const result = await command.execute({ command: 'git', args: ['unpack-objects'], cwd: '/repo', env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () { yield input.subarray(0, 8); yield input.subarray(8); })(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    } as CommandContext);
    assert.equal(result.exitCode, expected, stderr);
    assert.equal(stdout, '');
    if (expected === 0) {
      assert.equal(stderr, '');
      assert.deepEqual(inflateSync(await readFuseFile(fs, objectPath)), wrapped);
    } else {
      assert.ok(stderr.includes('checksum'), stderr);
      await assert.rejects(statFusePath(fs, objectPath));
    }
  }
});
