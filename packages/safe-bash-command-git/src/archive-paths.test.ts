import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryFileSystem } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('archive exports only the selected committed report through WASM', async () => {
  const fs = new MemoryFileSystem();
  await fs.mkdir('/repo', { recursive: true });
  const run = runner(fs);
  for (const args of [['init', '-b', 'main'], ['config', 'user.name', 'Audit'], ['config', 'user.email', 'audit@example.invalid']]) {
    const result = await run(args);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  await fs.writeFile('/repo/report', new TextEncoder().encode('approved\n'));
  await fs.writeFile('/repo/forecast', new TextEncoder().encode('draft\n'));
  for (const args of [['add', '-A'], ['commit', '-m', 'release']]) {
    const result = await run(args);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  await fs.writeFile('/repo/report', new TextEncoder().encode('uncommitted\n'));
  const result = await run(['archive', '--format=tar', '-o', 'release.tar', 'HEAD', 'report']);
  assert.equal(result.exitCode, 0, result.stderr);
  const bytes = await fs.readFile('/repo/release.tar');
  assert.equal(new TextDecoder().decode(bytes.subarray(0, 7)), 'report\0');
  assert.equal(new TextDecoder().decode(bytes.subarray(512, 521)), 'approved\n');
  assert.equal(bytes.length, 2048);
  assert.ok(bytes.subarray(1024).every(byte => byte === 0), 'no extra archive members');

  const missing = await run(['archive', '-o', 'release.tar', 'HEAD', 'report', 'missing']);
  assert.equal(missing.exitCode, 128);
  assert.equal(missing.stderr, "fatal: pathspec 'missing' did not match any files\n");
  assert.deepEqual(await fs.readFile('/repo/release.tar'), bytes);
});
