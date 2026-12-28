import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, symlinkFusePath, writeFuseFile, type FuseFileSystem } from '@poe-code/safe-fs/runtime-core';
import { createFdCommand, evalSyncFd, type SyncFdVfsNode } from './index.js';

async function search(fs: FuseFileSystem, args: readonly string[], signal = new AbortController().signal) {
  let stdout = '', stderr = '';
  const result = await createFdCommand().execute({
    command: 'fd', args, cwd: '/', env: {}, fs, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

const cases = [
  [['--size', '11b'], 'link.ts', 'tree/link.ts\n'],
  [['-t', 'l', '--size', '11b'], 'link.ts', 'tree/link.ts\n'],
  [['--size', '5b'], 'link.ts', ''],
  [['-L', '--size', '5b'], 'link.ts', 'tree/link.ts\n'],
  [['-L', '--size', '11b'], 'link.ts', ''],
  [['-t', 'f', '--size', '11b'], 'link.ts', ''],
  [[], 'link.ts', 'tree/link.ts\n'],
  [['--size', '+0b'], 'dir-link', ''],
  [['--size', '5b'], 'main.ts', 'tree/src/main.ts\n'],
] as const;

for (const [options, pattern, expected] of cases) {
  const args = ['-I', '-F', ...options, pattern, 'tree'];
  test(`async size filtering: ${args.join(' ')}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, '/tree/src', { recursive: true });
    await writeFuseFile(fs, '/tree/src/main.ts', new TextEncoder().encode('code\n'));
    await symlinkFusePath(fs, 'src/main.ts', '/tree/link.ts');
    await symlinkFusePath(fs, 'src', '/tree/dir-link');
    assert.deepEqual(await search(fs, args), { exitCode: 0, stdout: expected, stderr: '' });
  });
  test(`sync size filtering: ${args.join(' ')}`, () => {
    assert.equal(evalSyncFd(args, '/', path => {
      if (path === '/tree') return { type: 'directory', size: 0, children: [
        { name: 'src', type: 'directory', size: 0 },
        { name: 'link.ts', type: 'symlink', size: 11 },
        { name: 'dir-link', type: 'symlink', size: 3 },
      ] };
      if (path === '/tree/src' || path === '/tree/dir-link') return { type: 'directory', size: 0,
        children: [{ name: 'main.ts', type: 'file', size: 5 }] };
      if (path === '/tree/link.ts') return { type: 'file', size: 5 };
      return undefined;
    }), expected);
  });
}

for (const target of [undefined, { type: 'symlink', size: 11 }] as const)
test(`sync size filtering defers when the inspector returns ${target?.type}`, () => {
  assert.equal(evalSyncFd(['-I', '-F', '--size', '11b', 'link.ts', 'tree'], '/', path => {
    if (path === '/tree') return { type: 'directory', size: 0,
      children: [{ name: 'link.ts', type: 'symlink', size: 11 }] };
    return target;
  }), undefined);
});

for (const follow of [false, true]) test(`sync size filtering inspects each target once (follow=${follow})`, () => {
  const inspected: string[] = [];
  const children: NonNullable<SyncFdVfsNode['children']> = [
    { name: 'link.ts', type: 'symlink', size: 11 },
    { name: 'other', type: 'symlink', size: 11 },
  ];
  assert.equal(evalSyncFd(['-I', ...(follow ? ['-L'] : []), '-F', '--size', follow ? '5b' : '11b', 'link.ts', 'tree'], '/', path => {
    if (path === '/tree') return { type: 'directory', size: 0, children };
    inspected.push(path);
    return { type: 'file', size: 5 };
  }), 'tree/link.ts\n');
  assert.equal(inspected.filter(path => path === '/tree/link.ts').length, 1);
});

for (const cancel of [false, true]) test(`async size probes release references and bound link resolution (cancel=${cancel})`, async t => {
  const core = createMemoryFuseFileSystem();
  t.after(() => core.destroy());
  await mkdirFusePath(core, '/tree');
  await symlinkFusePath(core, 'missing', '/tree/broken');
  await symlinkFusePath(core, 'loop', '/tree/loop');
  const controller = new AbortController(), reason = new Error('cancel size probe');
  let acquired = 0, forgotten = 0, opened = 0, closed = 0, links = 0;
  const fs = { ...core,
    async lookup(...args: Parameters<typeof core.lookup>) {
      const entry = await core.lookup(...args); acquired++; return entry;
    },
    async forget(...args: Parameters<typeof core.forget>) { forgotten += args[1]; return core.forget(...args); },
    async opendir(...args: Parameters<typeof core.opendir>) { opened++; return core.opendir(...args); },
    async releasedir(...args: Parameters<typeof core.releasedir>) { closed++; return core.releasedir(...args); },
    async readlink(...args: Parameters<typeof core.readlink>) {
      assert.ok(++links <= 41, 'target resolution must retain the filesystem symlink limit');
      if (cancel) controller.abort(reason);
      return core.readlink(...args);
    },
    async read() { assert.fail('size probes must not read file contents'); },
  };
  const result = search(fs, ['-I', '--show-errors', '--size', '+0b', '', 'tree'], controller.signal);
  if (cancel) await assert.rejects(result, error => error === reason);
  else assert.deepEqual(await result, { exitCode: 0, stdout: '', stderr: '' });
  assert.ok(links > 0, 'size probes must establish the target type');
  assert.equal(acquired, forgotten);
  assert.equal(opened, closed);
});
