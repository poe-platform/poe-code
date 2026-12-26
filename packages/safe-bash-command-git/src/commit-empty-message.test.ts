import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

// Recorded native Git 2.56.1 exit status, diagnostic, and raw commit message.
for (const { name, existing, args, message } of [
  { name: 'empty initial', existing: false, args: ['-q', '-m', ''], message: null },
  { name: 'empty long option', existing: false, args: ['-q', '--message='], message: null },
  { name: 'empty existing', existing: true, args: ['-qm', ''], message: null },
  { name: 'empty amend', existing: true, args: ['--amend', '-qm', ''], message: null },
  { name: 'spaces', existing: false, args: ['-qm', '   '], message: null },
  { name: 'newlines', existing: false, args: ['-qm', '\n\n'], message: null },
  { name: 'allowed initial', existing: false, args: ['-qm', '', '--allow-empty-message'], message: '' },
  { name: 'allowed existing', existing: true, args: ['-qm', '', '--allow-empty-message'], message: '' },
  { name: 'allowed amend', existing: true, args: ['--amend', '-qm', '', '--allow-empty-message'], message: '' },
  { name: 'allowed spaces', existing: false, args: ['-qm', '   ', '--allow-empty-message'], message: '' },
  { name: 'ordinary control', existing: false, args: ['-qm', 'ordinary'], message: 'ordinary\n' },
  { name: 'paragraph control', existing: false, args: ['-qm', 'first', '-m', 'second'], message: 'first\n\nsecond\n' },
]) {
  test(`commit message: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, '/repo', { recursive: true });
      const run = runner(fs);
      const ok = async (args: string[]) => {
        const result = await run(args);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, '');
        return result.stdout;
      };
      const write = (path: string, text: string) => writeFuseFile(fs, `/repo/${path}`, new TextEncoder().encode(text));
      await ok(['init', '-b', 'main']);
      await write('a', 'base-a\n');
      await write('b', 'base-b\n');
      await ok(['add', 'a', 'b']);
      if (existing) {
        await ok(['commit', '-qm', 'initial']);
        await write('a', 'changed-a\n');
        await ok(['add', 'a']);
      }
      const head = await run(['rev-parse', '--verify', 'HEAD']);
      const index = await readFuseFile(fs, '/repo/.git/index');
      const result = await run(['commit', ...args]);
      assert.equal(result.stdout, '');
      assert.equal(result.exitCode, message === null ? 1 : 0);
      assert.equal(result.stderr, message === null ? 'Aborting commit due to empty commit message.\n' : '');
      if (message === null) {
        assert.deepEqual(await run(['rev-parse', '--verify', 'HEAD']), head);
        assert.deepEqual(await readFuseFile(fs, '/repo/.git/index'), index);
      }
      if (message !== null || existing) {
        const raw = await ok(['cat-file', '-p', 'HEAD']);
        assert.equal(raw.slice(raw.indexOf('\n\n') + 2), message ?? 'initial\n');
        assert.equal(await ok(['show', 'HEAD:a']), message !== null && existing ? 'changed-a\n' : 'base-a\n');
        assert.equal(await ok(['show', 'HEAD:b']), 'base-b\n');
      }
      assert.equal(await ok(['show', ':a']), existing ? 'changed-a\n' : 'base-a\n');
      assert.equal(await ok(['show', ':b']), 'base-b\n');
    } finally {
      await fs.destroy();
    }
  });
}
