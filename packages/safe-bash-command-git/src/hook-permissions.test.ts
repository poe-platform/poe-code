import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('commit ignores non-executable hooks and executes executable hooks', async () => {
  for (const mode of [0o644, 0o755]) {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs);
    assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
    await writeFuseFile(fs, '/repo/.git/hooks/pre-commit', new TextEncoder().encode(
      '#!/bin/sh\necho hook-output\necho hook-error >&2\necho ran > marker\nexit 1\n',
    ), { mode });
    const result = await run(['commit', '--allow-empty', '-m', 'test']);
    if (mode === 0o644) {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(!result.stdout.includes('hook-output'));
      assert.ok(!result.stderr.includes('hook-error'));
      await assert.rejects(statFusePath(fs, '/repo/marker'));
      assert.equal((await statFusePath(fs, '/repo/.git/refs/heads/main')).type, 'file');
    } else {
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes('hook-output'));
      assert.ok(result.stderr.includes('hook-error'));
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/marker')), 'ran\n');
      await assert.rejects(statFusePath(fs, '/repo/.git/refs/heads/main'));
    }
  }
});
