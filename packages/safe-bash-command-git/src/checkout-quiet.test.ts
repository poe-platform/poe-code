import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const [command, create] of [['checkout', '-b'], ['switch', '-c']]) {
  for (const flag of ['', '-q', '--quiet']) {
    test(`${command} ${flag} reports branch transitions while preserving branch and file effects`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, '/repo', { recursive: true });
        const run = runner(fs);
        const ok = async (args: string[]) => {
          const result = await run(args);
          assert.equal(result.exitCode, 0, result.stderr);
          return result;
        };
        const write = (text: string) => writeFuseFile(fs, '/repo/file', new TextEncoder().encode(text));
        await ok(['init', '-b', 'main']);
        await write('main\n');
        await ok(['add', 'file']);
        await ok(['commit', '-m', 'base']);
        const flags = flag ? [flag] : [];
        // Recorded native Git expectations: exit 0, empty stdout, stderr unless quiet.
        const created = await ok([command, ...flags, create, 'feature']);
        assert.equal(created.stdout, '');
        assert.equal(created.stderr, flag ? '' : "Switched to a new branch 'feature'\n");
        assert.equal((await ok(['branch', '--show-current'])).stdout, 'feature\n');
        await write('feature\n');
        await ok(['commit', '-am', 'feature']);
        const switched = await ok([command, ...flags, 'main']);
        assert.equal(switched.stdout, '');
        assert.equal(switched.stderr, flag ? '' : "Switched to branch 'main'\n");
        assert.equal((await ok(['branch', '--show-current'])).stdout, 'main\n');
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/file')), 'main\n');
        const repeated = await ok([command, ...flags, 'main']);
        assert.equal(repeated.stdout, '');
        assert.equal(repeated.stderr, flag ? '' : "Already on 'main'\n");
        assert.equal((await ok(['branch', '--show-current'])).stdout, 'main\n');
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/file')), 'main\n');
        const failed = await run([command, ...flags, create, 'main']);
        assert.equal(failed.exitCode, 128);
        assert.equal(failed.stdout, '');
        assert.equal(failed.stderr, "fatal: branch 'main' already exists\n");
      } finally {
        await fs.destroy();
      }
    });
  }
}
