import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const value of [' leading', 'trailing ', ' leading and trailing ', '\tvalue\t', '\nvalue\n', '\u00a0value\u00a0', '  ', 'plain', 'first=second', '']) {
  test(`published Git preserves explicit configuration value ${JSON.stringify(value)}`, async () => {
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
      await ok(['init', '-b', 'main']);
      await ok(['config', 'audit.note', 'original']);
      const before = await readFuseFile(fs, '/repo/.git/config');
      assert.equal(await ok(['-c', `audit.note=${value}`, 'config', '--get', 'audit.note']), `${value}\n`);
      assert.deepEqual(await readFuseFile(fs, '/repo/.git/config'), before);
      assert.equal(await ok(['config', '--get', 'audit.note']), 'original\n');
    } finally {
      await fs.destroy();
    }
  });
}

// Filename bytes and Boolean results recorded from native Git 2.56.1, LC_ALL=C.
for (const stored of [undefined, 'false', 'true']) {
  for (const [setting, expected] of [
    ['core.quotePath', true],
    ['core.quotePath=', false],
    ['core.quotePath=true', true],
    ['core.quotePath=false', false],
  ] as const) {
    test(`published Git Boolean override ${setting} with stored ${stored}`, async () => {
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
        await ok(['init', '-b', 'main']);
        if (stored !== undefined) await ok(['config', 'core.quotePath', stored]);
        await writeFuseFile(fs, '/repo/café.txt', new TextEncoder().encode('content\n'));
        await ok(['add', '.']);
        const before = await readFuseFile(fs, '/repo/.git/config');
        const quoted = '"caf\\303\\251.txt"\n';
        const literal = 'café.txt\n';
        const checks: [string[], string][] = [
          [['ls-files'], expected ? quoted : literal],
          [['config', '--bool', '--get', 'core.quotePath'], `${expected}\n`],
          [['config', '--bool', '--get-all', 'core.quotePath'], `${stored === undefined ? '' : `${stored}\n`}${expected}\n`],
        ];
        if (setting.includes('=')) checks.push([['config', '--get', 'core.quotePath'], `${setting.split('=')[1]}\n`]);
        for (const [args, output] of checks) {
          assert.equal(await ok(['-c', setting, ...args]), output);
          assert.deepEqual(await readFuseFile(fs, '/repo/.git/config'), before);
          assert.equal(await ok(['ls-files']), stored === 'false' ? literal : quoted);
          const result = await run(['config', '--bool', '--get', 'core.quotePath']);
          assert.equal(result.exitCode, stored === undefined ? 1 : 0);
          assert.equal(result.stdout, stored === undefined ? '' : `${stored}\n`);
          assert.equal(result.stderr, '');
        }
      } finally {
        await fs.destroy();
      }
    });
  }
}

test('published Git keeps configuration overrides local across queries, aliases, failures, and edits', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      return result.stdout;
    };
    const config = () => readFuseFile(fs, '/repo/.git/config');
    await ok(['init', '-b', 'main']);
    await ok(['config', 'user.name', 'Audit Author']);
    await ok(['config', 'user.email', 'audit@example.com']);
    await ok(['config', 'alias.who', 'config --get user.name']);
    const before = await config();
    assert.equal(await ok(['-c', 'user.name=First', '-cuser.name=Last', 'config', '--get', 'user.name']), 'Last\n');
    assert.deepEqual(await config(), before);
    assert.equal(await ok(['-c', 'user.name=First', '-c', 'user.name=Last', 'config', '--get-all', 'user.name']), 'Audit Author\nFirst\nLast\n');
    const stored = await ok(['config', '--list']);
    assert.equal(await ok(['-c', 'user.name=Temporary', '-c', 'diff.context=0', 'config', '--list']), `${stored}user.name=Temporary\ndiff.context=0\n`);
    assert.equal(await ok(['-c', 'user.name=Temporary', '-c', 'alias.once=who', 'once']), 'Temporary\n');
    assert.equal(await ok(['who']), 'Audit Author\n');
    assert.notEqual((await run(['once'])).exitCode, 0);
    for (const args of [['not-a-command'], ['status', '--invalid'], ['commit', '-m', 'empty'], ['config', '--get', 'missing.key']]) {
      assert.notEqual((await run(['-c', 'user.name=Temporary', ...args])).exitCode, 0);
      assert.deepEqual(await config(), before);
      assert.equal(await ok(['config', 'user.name']), 'Audit Author\n');
    }
    assert.equal((await run(['-c', 'core.quotePath=false', 'config', '--unset', 'core.quotePath'])).exitCode, 5);
    assert.deepEqual(await config(), before);
    await ok(['-c', 'user.name=Temporary', 'config', 'user.email', 'new@example.com']);
    assert.equal(await ok(['config', 'user.name']), 'Audit Author\n');
    assert.equal(await ok(['config', 'user.email']), 'new@example.com\n');
    await ok(['-c', 'user.name=Temporary', 'config', 'user.name', 'Persistent']);
    await ok(['-c', 'user.name=Temporary', 'config', '--add', 'user.name', 'Added']);
    assert.equal(await ok(['config', '--get-all', 'user.name']), 'Persistent\nAdded\n');
    await ok(['-c', 'user.name=Temporary', 'config', '--unset-all', 'user.name']);
    assert.equal((await run(['config', 'user.name'])).exitCode, 1);
  } finally {
    await fs.destroy();
  }
});

test('published Git restores normal authors and filename quoting after a one-off override', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      return result.stdout;
    };
    await ok(['init', '-b', 'main']);
    await ok(['config', 'user.name', 'Audit Author']);
    await ok(['config', 'user.email', 'audit@example.com']);
    const before = await readFuseFile(fs, '/repo/.git/config');
    const write = (value: string) => writeFuseFile(fs, '/repo/café.txt', new TextEncoder().encode(value));
    await write('base\n');
    await ok(['add', '.']);
    await ok(['commit', '-m', 'base']);
    await write('revised\n');
    assert.equal(await ok(['-c', 'core.quotePath=false', 'status', '--porcelain']), ' M café.txt\n');
    assert.equal(await ok(['status', '--porcelain']), ' M "caf\\303\\251.txt"\n');
    assert.equal(await ok(['ls-files']), '"caf\\303\\251.txt"\n');
    assert.equal(await ok(['diff', '--name-only']), '"caf\\303\\251.txt"\n');
    await ok(['add', '.']);
    await ok(['-c', 'user.name=Temporary Author', '-c', 'user.email=temporary@example.com', 'commit', '-m', 'temporary']);
    assert.equal(await ok(['log', '-1', '--format=%an|%ae|%cn|%ce']), 'Temporary Author|temporary@example.com|Temporary Author|temporary@example.com\n');
    await ok(['commit', '--allow-empty', '-m', 'final']);
    assert.equal(await ok(['log', '-1', '--format=%an|%ae|%cn|%ce']), 'Audit Author|audit@example.com|Audit Author|audit@example.com\n');
    assert.deepEqual(await readFuseFile(fs, '/repo/.git/config'), before);
  } finally {
    await fs.destroy();
  }
});
