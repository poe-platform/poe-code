import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('short status quotes filenames through the published WASM runtime', async () => {
  const names = [
    ['plain.txt', 'plain.txt'],
    ['space name.txt', '"space name.txt"'],
    ['tab\tname.txt', '"tab\\tname.txt"'],
    ['line\nname.txt', '"line\\nname.txt"'],
    ['quote"name.txt', '"quote\\"name.txt"'],
    ['back\\slash.txt', '"back\\\\slash.txt"'],
    ['café.txt', '"caf\\303\\251.txt"'],
    ['\ufefflead.txt', '"\\357\\273\\277lead.txt"'],
  ];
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
    const write = (name: string, contents: string) =>
      writeFuseFile(fs, `/repo/${name}`, new TextEncoder().encode(contents));
    await ok(['init', '-b', 'main']);
    for (const [name] of names) await write(name, 'old\n');
    await ok(['add', '.']);
    await ok(['commit', '-m', 'base']);
    for (const [name] of names) await write(name, 'new\n');
    for (const [name, quoted] of names) {
      for (const option of ['--porcelain', '--porcelain=v1', '--short', '-s']) {
        assert.equal(await ok(['status', option, '--', name]), ` M ${quoted}\n`);
      }
      assert.equal(await ok(['status', '--short', '--branch', '-uno', '--', name]), `## main\n M ${quoted}\n`);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/repo/${name}`)), 'new\n');
    }
    assert.equal(await ok(['-c', 'core.quotePath=false', 'status', '--short', '--', 'café.txt']), ' M café.txt\n');
    await ok(['add', '.']);
    await ok(['commit', '-m', 'updated']);
    assert.equal(await ok(['status', '--porcelain']), '');
    await ok(['mv', 'space name.txt', 'renamed\nfile.txt']);
    assert.equal(await ok(['status', '--porcelain']), 'R  "space name.txt" -> "renamed\\nfile.txt"\n');
    await ok(['commit', '-m', 'renamed']);
    await write('.gitignore', 'ignored*\n');
    await ok(['add', '.gitignore']);
    await ok(['commit', '-m', 'ignore']);
    await mkdirFusePath(fs, '/repo/new dir', { recursive: true });
    await write('new dir/tab\tfile', 'new\n');
    await write('ignored\tfile', 'ignored\n');
    assert.equal(await ok(['status', '--short', '--ignored']), '?? "new dir/"\n!! "ignored\\tfile"\n');
    assert.equal(await ok(['status', '--porcelain', '-uall']), '?? "new dir/tab\\tfile"\n');
  } finally {
    await fs.destroy();
  }
});
