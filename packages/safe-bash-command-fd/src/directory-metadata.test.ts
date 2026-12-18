import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, FsError } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile, setattrFusePath, symlinkFusePath, createMountFuseFileSystem, type FuseFileSystem } from '@poe-code/safe-fs/runtime-core';
import { createFdCommand } from './index.js';

async function search(fs: FuseFileSystem, args: string[], signal = new AbortController().signal) {
  let stdout = '', stderr = '';
  const result = await createFdCommand().execute({
    command: 'fd', args, cwd: '/input', env: {}, fs,
    signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

for (const count of [10, 100]) test(`name/type searches do not stat ${count} ordinary leaves`, async t => {
  const core = createMemoryFuseFileSystem();
  t.after(() => core.destroy());
  await mkdirFusePath(core, '/input');
  const names = Array.from({ length: count }, (_, i) => `file-${String(i).padStart(3, '0')}.txt`);
  for (const [i, name] of names.entries()) await writeFuseFile(core, '/input/' + name, new Uint8Array(i + 1));
  const lookups: string[] = [], stats: string[] = [];
  let opened = 0, closed = 0, acquired = 0, forgotten = 0;
  const fs = { ...core,
    async lookup(...args: Parameters<typeof core.lookup>) {
      lookups.push(new TextDecoder().decode(args[1]));
      const entry = await core.lookup(...args);
      acquired++;
      return entry;
    },
    async getattr(...args: Parameters<typeof core.getattr>) {
      const attr = await core.getattr(...args);
      stats.push(attr.type);
      return attr;
    },
    async opendir(...args: Parameters<typeof core.opendir>) { opened++; return core.opendir(...args); },
    async releasedir(...args: Parameters<typeof core.releasedir>) { closed++; return core.releasedir(...args); },
    async forget(...args: Parameters<typeof core.forget>) { forgotten += args[1]; return core.forget(...args); },
    async read() { assert.fail('name/type searches must not read file payloads'); },
  };
  for (const [args, stdout] of [
    [['--type', 'f', '.', '/input'], names.map(name => '/input/' + name + '\n').join('')],
    [['-F', 'file-000'], 'file-000.txt\n'],
    [['-F', 'missing'], ''],
    [['-e', 'txt', '--max-results', '1'], 'file-000.txt\n'],
    [['-q'], ''],
  ] as const) {
    lookups.length = stats.length = 0;
    assert.deepEqual(await search(fs, ['--no-ignore', '--hidden', ...args]), { exitCode: 0, stdout, stderr: '' });
    assert.deepEqual(lookups.filter(name => name !== 'input'), []);
    assert.ok(stats.every(type => type === 'directory'));
    assert.equal(opened, closed);
    assert.equal(acquired, forgotten);
  }
});

test('metadata filters inspect real attributes only on eligible entries', async t => {
  const core = createMemoryFuseFileSystem();
  t.after(() => core.destroy());
  await mkdirFusePath(core, '/input/empty-dir', { recursive: true });
  await mkdirFusePath(core, '/input/full-dir');
  await writeFuseFile(core, '/input/full-dir/child', new Uint8Array());
  const names = ['a-empty', 'b-small', 'c-large'];
  for (const [i, name] of names.entries()) {
    await writeFuseFile(core, '/input/' + name, new Uint8Array([0, 1, 100][i]!));
    await setattrFusePath(core, '/input/' + name, { mode: i === 1 ? 0o755 : 0o644, mtimeNs: BigInt(i + 1) * 1_000_000_000n });
  }
  const lookups: string[] = [];
  let opened = 0, closed = 0;
  const fs = { ...core,
    async lookup(...args: Parameters<typeof core.lookup>) { lookups.push(new TextDecoder().decode(args[1])); return core.lookup(...args); },
    async opendir(...args: Parameters<typeof core.opendir>) { opened++; return core.opendir(...args); },
    async releasedir(...args: Parameters<typeof core.releasedir>) { closed++; return core.releasedir(...args); },
    async read() { assert.fail('metadata filters must not read payloads'); },
  };
  for (const [args, stdout, leaves] of [
    [['-S', '100b'], 'c-large\n', names],
    [['-t', 'e'], 'a-empty\nempty-dir/\n', names],
    [['-t', 'f', '--changed-within', '@2'], 'c-large\n', names],
    [['-t', 'f', '--changed-before', '@2'], 'a-empty\n', names],
    [['-t', 'x'], 'b-small\n', names],
    [['-tf', '-tx'], 'b-small\n', names],
    [['-tx', '-tf'], 'b-small\n', names],
    [['-tf'], 'a-empty\nb-small\nc-large\n', []],
    [['-S', '100b', '-F', 'c-large'], 'c-large\n', ['c-large']],
    [['-S', '100b', '-F', 'missing'], '', []],
    [['-S', '+0b', '--max-results', '1'], 'a-empty\n', ['a-empty']],
    [['-S', '+0b', '-q'], '', ['a-empty']],
  ] as const) {
    lookups.length = 0;
    assert.deepEqual(await search(fs, ['-I', '-d', '1', ...args]), { exitCode: 0, stdout, stderr: '' });
    assert.deepEqual(lookups.filter(name => names.includes(name)), leaves);
    assert.equal(opened, closed);
  }
});

test('physical links use entry types while followed links retain metadata and loop checks', async t => {
  const core = createMemoryFuseFileSystem();
  t.after(() => core.destroy());
  await mkdirFusePath(core, '/input/dir', { recursive: true });
  await writeFuseFile(core, '/input/dir/child', new Uint8Array(100));
  await symlinkFusePath(core, 'absent', '/input/broken');
  await symlinkFusePath(core, 'dir', '/input/dir-link');
  await symlinkFusePath(core, 'dir/child', '/input/file-link');
  await symlinkFusePath(core, '.', '/input/loop');
  let links = 0;
  const fs = { ...core, async readlink(...args: Parameters<typeof core.readlink>) { links++; return core.readlink(...args); } };
  assert.deepEqual(await search(fs, ['-I', '-d', '1', '-t', 'l']), {
    exitCode: 0, stdout: 'broken\ndir-link\nfile-link\nloop\n', stderr: '',
  });
  assert.equal(links, 0);
  for (const [args, stdout] of [
    [['-t', 'f'], 'dir/child\ndir-link/child\nfile-link\n'],
    [['-t', 'l'], 'broken\n'],
    [['-S', '100b'], 'dir/child\ndir-link/child\nfile-link\n'],
    [['-t', 'd', '--prune'], 'dir/\ndir-link/\n'],
  ] as const) {
    assert.deepEqual(await search(fs, ['-I', '-L', ...args]), { exitCode: 0, stdout, stderr: '' });
  }
  assert.ok(links > 0);
});

test('ignore rules, hidden names and exclusions reject entries without leaf metadata', async t => {
  const core = createMemoryFuseFileSystem();
  t.after(() => core.destroy());
  await mkdirFusePath(core, '/input/ignored-dir', { recursive: true });
  await mkdirFusePath(core, '/input/kept-dir');
  for (const name of ['ignored-dir/child', 'kept-dir/child', 'skip.txt', 'keep.txt', '.hidden', 'excluded'])
    await writeFuseFile(core, '/input/' + name, new Uint8Array());
  await writeFuseFile(core, '/input/.ignore', new TextEncoder().encode('skip.txt\nignored-dir/\n'));
  const lookups: string[] = [];
  const fs = { ...core, async lookup(...args: Parameters<typeof core.lookup>) {
    lookups.push(new TextDecoder().decode(args[1])); return core.lookup(...args);
  } };
  assert.deepEqual(await search(fs, ['--no-ignore-parent', '--no-ignore-vcs', '-E', 'excluded']), {
    exitCode: 0, stdout: 'keep.txt\nkept-dir/\nkept-dir/child\n', stderr: '',
  });
  assert.deepEqual([...new Set(lookups)].sort(), ['.ignore', 'input', 'kept-dir']);
});

for (const [args, attribute] of [[['-tx'], 'mode'], [['-tf', '-tx'], 'mode'], [['-tx', '-tf'], 'mode'], [['--changed-before', '@2'], 'mtimeNs']] as const)
test(`required ${attribute} remains an error when unavailable for ${args.join(" ")}`, async t => {
  const core = createMemoryFuseFileSystem();
  t.after(() => core.destroy());
  await mkdirFusePath(core, '/input');
  await writeFuseFile(core, '/input/file', new Uint8Array());
  const fs = { ...core, async lookup(...args: Parameters<typeof core.lookup>) {
    const entry = await core.lookup(...args);
    if (entry.attr.type !== 'file') return entry;
    const attr = { ...entry.attr };
    delete attr[attribute];
    return { ...entry, attr };
  } };
  const result = await search(fs, ['-I', ...args]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /unavailable/);
});

test('metadata lookup failures are reported and later siblings still run', async t => {
  const core = createMemoryFuseFileSystem();
  t.after(() => core.destroy());
  await mkdirFusePath(core, '/input');
  for (const name of ['denied', 'good']) await writeFuseFile(core, '/input/' + name, new Uint8Array(100));
  const fs = { ...core, async lookup(...args: Parameters<typeof core.lookup>) {
    if (new TextDecoder().decode(args[1]) === 'denied') throw new FsError('EACCES');
    return core.lookup(...args);
  } };
  const result = await search(fs, ['-I', '--show-errors', '-S', '100b']);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, 'good\n');
  assert.match(result.stderr, /EACCES/);
});

test('followed links cannot escape a mounted filesystem', async t => {
  const root = createMemoryFuseFileSystem(), mounted = createMemoryFuseFileSystem();
  await writeFuseFile(root, '/outside', new Uint8Array());
  await writeFuseFile(mounted, '/inside', new Uint8Array());
  await symlinkFusePath(mounted, '../outside', '/escape');
  await symlinkFusePath(mounted, '/inside', '/absolute');
  const fs = createMountFuseFileSystem([
    { path: '/', core: root, readOnly: true },
    { path: '/input', core: mounted, readOnly: true },
  ]);
  t.after(async () => { await fs.destroy(); await mounted.destroy(); await root.destroy(); });
  const result = await search(fs, ['-I', '--show-errors', '-L', '-t', 'f']);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, 'absolute\ninside\n');
  assert.match(result.stderr, /EACCES/);
});

test('cancellation after enumeration closes handles without processing leaves', async t => {
  const core = createMemoryFuseFileSystem();
  t.after(() => core.destroy());
  await mkdirFusePath(core, '/input');
  await writeFuseFile(core, '/input/file', new Uint8Array());
  const controller = new AbortController(), reason = new Error('cancel search');
  let opened = 0, closed = 0;
  const fs = { ...core,
    async opendir(...args: Parameters<typeof core.opendir>) { opened++; return core.opendir(...args); },
    async releasedir(...args: Parameters<typeof core.releasedir>) {
      await core.releasedir(...args); closed++; controller.abort(reason);
    },
    async lookup(...args: Parameters<typeof core.lookup>) {
      assert.notEqual(new TextDecoder().decode(args[1]), 'file');
      return core.lookup(...args);
    },
  };
  await assert.rejects(search(fs, ['-I'], controller.signal), error => error === reason);
  assert.equal(opened, 1);
  assert.equal(closed, opened);
});

for (const operation of ['getattr', 'readlink', 'readdir'] as const)
test(`name/type searches preserve ${operation} requirement admission`, async t => {
  const core = createMemoryFuseFileSystem();
  t.after(() => core.destroy());
  await mkdirFusePath(core, '/input');
  await writeFuseFile(core, '/input/file', new Uint8Array());
  const fs = new Proxy(core, { get(target, key) { return key === operation ? undefined : Reflect.get(target, key); } });
  const result = await search(fs, ['-I', '-t', 'f']);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.ok(result.stderr.includes(operation));
});
