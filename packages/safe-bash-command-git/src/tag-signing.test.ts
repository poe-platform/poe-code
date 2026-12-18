import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { createGitCommand, evalSyncGit } from './index.js';
import { recordFileReads, runner } from '../tests/support.js';

const key = readFileSync(new URL('../tests/fixtures/tag-signing-key.txt', import.meta.url));

for (const fixture of [
  { name: 'explicit short options', path: '/repo/key', flags: ['-s', '-u', 'key'], config: [] },
  { name: 'relative external key', path: '/keys/key', flags: ['-s', '-u', '../keys/key'], config: [] },
  { name: 'attached key', path: '/repo/key', flags: ['-ukey'], config: [] },
  { name: 'absolute key', path: '/keys/key', flags: ['--sign', '--local-user=/keys/key'], config: [] },
  { name: 'configured signing', path: '/repo/key', flags: [], config: [['tag.gpgSign', 'true'], ['user.signingkey', 'key']] },
  { name: 'configured external key', path: '/keys/key', flags: ['-s'], config: [['user.signingkey', '/keys/key']] },
]) {
  test(`signed tags use a scoped virtual key: ${fixture.name}`, async (t) => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo', { recursive: true });
    await mkdirFusePath(fs, '/keys', { recursive: true });
    const run = runner(fs);
    for (const args of [['init'], ['commit', '--allow-empty', '-m', 'base'], ['config', 'gpg.format', 'ssh'],
      ...fixture.config.map(pair => ['config', ...pair])]) {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    await writeFuseFile(fs, fixture.path, key);
    await writeFuseFile(fs, '/repo/unrelated', new TextEncoder().encode('unrelated'));
    await writeFuseFile(fs, '/keys/unrelated', new TextEncoder().encode('unrelated'));
    const reads = recordFileReads(fs);
    // Capture the real bridge input while retaining the real signing engine.
    const Instance = WebAssembly.Instance;
    let tagEntries: { path: string; data: string }[] = [];
    t.mock.method(WebAssembly, 'Instance', function (module: WebAssembly.Module, imports: WebAssembly.Imports) {
      const instance = new Instance(module, imports);
      const exports = instance.exports as unknown as {
        memory: WebAssembly.Memory; git_execute(ptr: number, length: number): number;
      };
      return { exports: { ...exports, git_execute(ptr: number, length: number) {
        const input = JSON.parse(new TextDecoder().decode(new Uint8Array(exports.memory.buffer, ptr, length)));
        if (input.args.includes('tag')) tagEntries = input.entries;
        return exports.git_execute(ptr, length);
      } } };
    });
    const signed = await run(['tag', ...fixture.flags, '-m', 'message', 'v1']);
    assert.equal(signed.exitCode, 0, signed.stderr);
    assert.equal(tagEntries.find(entry => entry.path === fixture.path)?.data, key.toString('hex'));
    assert.ok(!reads.some(path => path.endsWith('/unrelated')), reads.join('\n'));
    const verified = await run(['verify-tag', 'v1']);
    assert.equal(verified.exitCode, 0, verified.stderr);
    assert.ok((verified.stdout + verified.stderr).includes('Good "git" signature'), JSON.stringify(verified));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, fixture.path)), key);
    reads.length = 0;
    assert.equal((await run(['tag'])).stdout, 'v1\n');
    assert.ok(!reads.includes(fixture.path), 'listing must not read the signing key');
    assert.ok(!reads.some(path => path.endsWith('/unrelated')), reads.join('\n'));
  });
}

for (const limits of [{ maxEntries: 2 }, { maxBytes: 64 }, { maxDepth: 1 }]) {
  test(`signed-tag snapshots retain admission: ${JSON.stringify(limits)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo/.git', { recursive: true });
    await writeFuseFile(fs, '/repo/key', key);
    const result = await runner(fs, createGitCommand({ limits }))(['tag', '-s', '-u', 'key', '-m', 'message', 'v1']);
    assert.equal(result.exitCode, 128);
    assert.ok(result.stderr.includes('limit') || result.stderr.includes('EFBIG'), result.stderr);
  });
}


test('invocation signing config selects the key and --no-sign does not read it', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', { recursive: true });
  await mkdirFusePath(fs, '/keys', { recursive: true });
  const run = runner(fs);
  assert.equal((await run(['init'])).exitCode, 0);
  assert.equal((await run(['commit', '--allow-empty', '-m', 'base'])).exitCode, 0);
  await writeFuseFile(fs, '/keys/key', key);
  const reads = recordFileReads(fs);
  const prefix = ['-c', 'tag.gpgSign=true', '-c', 'gpg.format=ssh', '-c', 'user.signingkey=/keys/key'];
  const signed = await run([...prefix, 'tag', '-m', 'message', 'signed']);
  assert.equal(signed.exitCode, 0, signed.stderr);
  assert.equal((await run(['verify-tag', 'signed'])).exitCode, 0);
  reads.length = 0;
  const unsigned = await run([...prefix, 'tag', '-s', '--no-sign', '-m', 'message', 'unsigned']);
  assert.equal(unsigned.exitCode, 0, unsigned.stderr);
  assert.ok(!reads.includes('/keys/key'));
  assert.notEqual((await run(['verify-tag', 'unsigned'])).exitCode, 0);
  reads.length = 0;
  assert.equal((await run([...prefix, 'tag', '--list'])).exitCode, 0);
  assert.ok(!reads.includes('/keys/key'));
  assert.equal(evalSyncGit(undefined, [...prefix, 'tag', '-m', 'message', 'next'], '/repo',
    () => { throw new Error('signing must use the async bridge'); }, () => undefined,
    undefined, () => true, () => true, () => true), undefined);
});

test('cancellation during signing-key reads never creates a tag', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', { recursive: true });
  const run = runner(fs);
  assert.equal((await run(['init'])).exitCode, 0);
  assert.equal((await run(['commit', '--allow-empty', '-m', 'base'])).exitCode, 0);
  await writeFuseFile(fs, '/repo/key', key);
  const reads = recordFileReads(fs);
  const controller = new AbortController();
  const read = fs.read;
  fs.read = async (...args) => {
    const bytes = await read(...args);
    if (reads.at(-1) === '/repo/key') controller.abort(new Error('cancel signing'));
    return bytes;
  };
  await assert.rejects(createGitCommand().execute({
    command: 'git', args: ['tag', '-s', '-u', 'key', '-m', 'message', 'v1'], cwd: '/repo', env: {}, fs,
    signal: controller.signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} },
  }), /cancel signing/);
  assert.equal((await run(['tag'])).stdout, '');
});
