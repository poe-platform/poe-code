import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Volume } from 'memfs';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { createGitCommand, evalSyncGit } from './index.js';
import { recordFileReads, runner } from '../tests/support.js';

const hook = '#!/bin/sh\nexit 1\n';

for (const command of ['commit', 'checkout', 'switch', 'merge', 'rebase', 'cherry-pick', 'revert', 'am', 'stash']) {
  test(`${command} supplies configured external hooks to the engine`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo/.git', { recursive: true });
    await mkdirFusePath(fs, '/hooks');
    await writeFuseFile(fs, '/repo/.git/HEAD', new TextEncoder().encode('ref: refs/heads/main\n'));
    await writeFuseFile(fs, '/repo/.git/config', new TextEncoder().encode('[core]\n hooksPath = /hooks\n'));
    await writeFuseFile(fs, '/hooks/pre-commit', new TextEncoder().encode(hook), { mode: 0o755 });
    let captured: { path: string; mode: number; data: string }[] = [];
    t.mock.method(WebAssembly, 'Instance', function () {
      const buffer = new ArrayBuffer(32768);
      let length = 0;
      return { exports: {
        memory: { buffer }, git_alloc: () => 0, git_free() {},
        git_execute(_ptr: number, size: number) {
          captured = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 0, size))).entries;
          const output = new TextEncoder().encode(JSON.stringify({ exitCode: 0, stdout: '', stderr: '', entries: null }));
          new Uint8Array(buffer, 0, output.length).set(output);
          length = output.length;
          return 0;
        },
        git_output_len: () => length,
      } };
    });
    assert.equal((await runner(fs, createGitCommand({ wasmModule: {} }))([command, '--allow-empty', '-m', 'message'])).exitCode, 0);
    const entry = captured.find(entry => entry.path === '/hooks/pre-commit');
    assert.ok(entry);
    assert.equal(entry.data, Buffer.from(hook).toString('hex'));
    assert.equal(entry.mode & 0o777, 0o755);
  });
}

for (const hooksPath of ['/hooks', 'hooks', '../hooks', '.git/policy-hooks']) {
  for (const present of [true, false]) {
    test(`commit with ${present ? 'rejecting' : 'absent'} hooks in ${hooksPath}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, '/repo');
      const run = runner(fs);
      for (const args of [['init', '-b', 'main'], ['commit', '--allow-empty', '-m', 'base'], ['config', 'core.hooksPath', hooksPath]]) {
        const result = await run(args);
        assert.equal(result.exitCode, 0, result.stderr);
      }
      await writeFuseFile(fs, '/repo/staged', new TextEncoder().encode('staged\n'));
      assert.equal((await run(['add', 'staged'])).exitCode, 0);
      if (present) {
        const dir = hooksPath === 'hooks' || hooksPath === '.git/policy-hooks' ? `/repo/${hooksPath}` : '/hooks';
        await mkdirFusePath(fs, dir);
        await writeFuseFile(fs, `${dir}/pre-commit`, new TextEncoder().encode(hook), { mode: 0o755 });
      }
      const head = await readFuseFile(fs, '/repo/.git/refs/heads/main');
      const index = await readFuseFile(fs, '/repo/.git/index');
      const result = await run(['commit', '-m', 'rejected']);
      assert.equal(result.exitCode, present ? 1 : 0, result.stderr);
      if (present) assert.deepEqual(await readFuseFile(fs, '/repo/.git/refs/heads/main'), head);
      else assert.notDeepEqual(await readFuseFile(fs, '/repo/.git/refs/heads/main'), head);
      assert.deepEqual(await readFuseFile(fs, '/repo/.git/index'), index);
    });
  }
}

test('status keeps unrelated virtual trees outside its snapshot', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo');
  const run = runner(fs);
  assert.equal((await run(['init'])).exitCode, 0);
  await mkdirFusePath(fs, '/unrelated');
  await writeFuseFile(fs, '/unrelated/large', new Uint8Array(65536));
  const reads = recordFileReads(fs);
  assert.equal((await run(['status'])).exitCode, 0);
  assert.ok(!reads.includes('/unrelated/large'));
});

test('synchronous commit includes external hooks and declines the rejecting result', () => {
  const fs = Volume.fromJSON({
    '/repo/.git/HEAD': 'ref: refs/heads/main\n',
    '/repo/.git/config': '[core]\n hooksPath = /hooks\n',
    '/hooks/pre-commit': hook,
  });
  fs.chmodSync('/hooks/pre-commit', 0o755);
  const reads: string[] = [];
  const inspect = (path: string) => {
    if (!fs.existsSync(path)) return undefined;
    const stat = fs.statSync(path);
    return stat.isDirectory()
      ? { type: 'directory' as const, mode: stat.mode, children: fs.readdirSync(path).map(name => ({ name })) }
      : { type: 'file' as const, mode: stat.mode };
  };
  const before = fs.toJSON();
  const refuse = () => assert.fail('rejecting hooks must not publish');
  assert.equal(evalSyncGit(undefined, ['commit', '--allow-empty', '-m', 'test'], '/repo', inspect, path => {
    reads.push(path);
    return fs.existsSync(path) ? fs.readFileSync(path) as Buffer : undefined;
  }, undefined, refuse, refuse, refuse), undefined);
  assert.ok(reads.includes('/hooks/pre-commit'));
  assert.deepEqual(fs.toJSON(), before);
});

for (const limits of [{ maxEntries: 2 }, { maxBytes: 32 }, { maxDepth: 1 }]) {
  test(`hook snapshots retain admission: ${JSON.stringify(limits)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo/.git', { recursive: true });
    await mkdirFusePath(fs, '/hooks/deep', { recursive: true });
    await writeFuseFile(fs, '/hooks/deep/pre-commit', new TextEncoder().encode(hook), { mode: 0o755 });
    const result = await runner(fs, createGitCommand({ limits }))(['commit', '--allow-empty', '-m', 'test']);
    assert.equal(result.exitCode, 128);
    assert.ok(result.stderr.includes('limit') || result.stderr.includes('EFBIG'), result.stderr);
  });
}

test('cancellation while reading an external hook prevents commit publication', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo');
  await mkdirFusePath(fs, '/hooks');
  const run = runner(fs);
  assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
  assert.equal((await run(['commit', '--allow-empty', '-m', 'base'])).exitCode, 0);
  assert.equal((await run(['config', 'core.hooksPath', '/hooks'])).exitCode, 0);
  await writeFuseFile(fs, '/hooks/pre-commit', new TextEncoder().encode(hook), { mode: 0o755 });
  const head = await readFuseFile(fs, '/repo/.git/refs/heads/main');
  const reads = recordFileReads(fs);
  const controller = new AbortController();
  const reason = new Error('cancel hook snapshot');
  const read = fs.read;
  fs.read = async (...args) => {
    const bytes = await read(...args);
    if (reads.at(-1) === '/hooks/pre-commit') controller.abort(reason);
    return bytes;
  };
  await assert.rejects(createGitCommand().execute({
    command: 'git', args: ['commit', '--allow-empty', '-m', 'test'], cwd: '/repo', env: {}, fs,
    signal: controller.signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} },
  }), error => error === reason);
  assert.deepEqual(await readFuseFile(fs, '/repo/.git/refs/heads/main'), head);
});
