import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile, setattrFusePath, symlinkFusePath, resolveFusePath } from '@poe-code/safe-fs/runtime-core';
import { createFdCommand, evalSyncFd, type SyncFdVfsNode } from './index.js';

const cases = [
  [['-te'], 'empty-dir/\nempty-file\nempty-program\n'],
  [['-te', '-tl'], 'empty-dir/\nempty-file\nempty-program\n'],
  [['-tl', '-te'], 'empty-dir/\nempty-file\nempty-program\n'],
  [['-te', '-tf'], 'empty-file\nempty-program\n'],
  [['-te', '-td'], 'empty-dir/\n'],
  [['-te', '-tl', '-tf'], 'empty-file\nempty-program\n'],
  [['-te', '-tl', '-td'], 'empty-dir/\n'],
  [['-te', '-tx'], 'empty-program\n'],
  [['-tl'], 'link-dir\nlink-file\n'],
  [['-te', '-tl', '-L'], 'empty-dir/\nempty-file\nempty-program\nlink-dir/\nlink-file\n'],
] as const;

for (const evaluator of ['async', 'sync']) test(`${evaluator} fd retains empty defaults and explicit type refinements`, async t => {
  const children = [
    { name: 'empty-dir', type: 'directory', size: 0 },
    { name: 'empty-file', type: 'file', size: 0, mode: 0o644 },
    { name: 'empty-program', type: 'file', size: 0, mode: 0o755 },
    { name: 'full-dir', type: 'directory', size: 0 },
    { name: 'full-file', type: 'file', size: 1, mode: 0o644 },
    { name: 'link-dir', type: 'symlink', size: 9 },
    { name: 'link-file', type: 'symlink', size: 10 },
  ] satisfies NonNullable<SyncFdVfsNode['children']>;
  const core = createMemoryFuseFileSystem();
  t.after(() => core.destroy());
  await mkdirFusePath(core, '/work');
  for (const entry of children) {
    const path = '/work/' + entry.name;
    if (entry.type === 'directory') await mkdirFusePath(core, path);
    else if (entry.type === 'file') await writeFuseFile(core, path, new Uint8Array(entry.size));
    else await symlinkFusePath(core, entry.name === 'link-dir' ? 'empty-dir' : 'empty-file', path);
  }
  await setattrFusePath(core, '/work/empty-program', { mode: 0o755 });
  await writeFuseFile(core, '/work/full-dir/child', new Uint8Array(1));
  let opened = 0, closed = 0;
  const fs = { ...core,
    async opendir(...args: Parameters<typeof core.opendir>) { opened++; return core.opendir(...args); },
    async releasedir(...args: Parameters<typeof core.releasedir>) { closed++; return core.releasedir(...args); },
    async read() { assert.fail('empty filters must not read file payloads'); },
  };
  for (const [options, expected] of cases) {
    const args = ['-I', '-d1', ...options];
    if (evaluator === 'sync') {
      assert.equal(evalSyncFd(args, '/work', path => {
        if (path === '/work') return { type: 'directory', size: 0, children };
        if (path === '/work/empty-dir' || path === '/work/link-dir') return { type: 'directory', size: 0, children: [] };
        if (path === '/work/link-file') return { type: 'file', size: 0 };
        if (path === '/work/full-dir') return { type: 'directory', size: 0, children: [{ name: 'child', type: 'file', size: 1 }] };
        return undefined;
      }), expected, args.join(' '));
    } else {
      let stdout = '', stderr = '';
      const result = await createFdCommand().execute({
        command: 'fd', args, cwd: '/work', env: {}, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: '' }, args.join(' '));
      assert.equal(opened, closed, 'empty and nonempty probes release directory handles');
    }
  }
});

test('empty directory probes request only one entry and release handles on failure', async t => {
  const core = createMemoryFuseFileSystem();
  await mkdirFusePath(core, '/work/dir', { recursive: true });
  const child = await resolveFusePath(core, '/work/dir');
  t.after(async () => { await child.forget(); core.destroy(); });
  let opened = 0, closed = 0;
  const fs = { ...core,
    async opendir(...args: Parameters<typeof core.opendir>) { opened++; return core.opendir(...args); },
    async releasedir(...args: Parameters<typeof core.releasedir>) { closed++; return core.releasedir(...args); },
    async readdir(...args: Parameters<typeof core.readdir>) {
      if (args[0] === child.ino) {
        assert.equal(args[3], 1, 'emptiness needs at most one entry');
        throw new Error('probe failed');
      }
      return core.readdir(...args);
    },
  };
  let stderr = '';
  const result = await createFdCommand().execute({
    command: 'fd', args: ['-I', '-d1', '-te', '--show-errors'], cwd: '/work', env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() { assert.fail('failed probes must not select directories'); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stderr, 'fd: probe failed\n');
  assert.equal(opened, closed);
});
