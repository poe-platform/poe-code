import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, type FuseStat } from '@poe-code/safe-fs/core';
import { createMountFuseFileSystem, mkdirFusePath, writeFuseFile, setattrFusePath, symlinkFusePath, statFusePath, type FuseFileSystem } from '@poe-code/safe-fs/runtime-core';
import { createFdCommand, evalSyncFd } from './index.js';
import { parseFdArguments } from './arguments.js';

// Documented fd v10.2.0 controls: https://github.com/sharkdp/fd/blob/v10.2.0/src/cli.rs
async function search(fs: FuseFileSystem, args: string[]) {
  let stdout = '', stderr = '';
  const result = await createFdCommand().execute({
    command: 'fd', args, cwd: '/input', env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    async invoke() { assert.fail('search must not execute commands'); },
  });
  return { ...result, stdout, stderr };
}

for (const [args, key, expected] of [
  [['-g', '--regex'], 'mode', 'regex'], [['--regex', '-g'], 'mode', 'glob'],
  [['-L', '--no-follow'], 'follow', false], [['--no-follow', '-L'], 'follow', true],
  [['-a', '--relative-path'], 'absolute', false], [['--relative-path', '-a'], 'absolute', true],
  [['--no-ignore-vcs', '--ignore-vcs'], 'ignoreVcs', true], [['--ignore-vcs', '--no-ignore-vcs'], 'ignoreVcs', false],
] as const) test(`override ${args.join(' ')}`, () => {
  assert.equal(parseFdArguments(args)[key], expected);
});

for (const [flags, expected] of [
  [['--changed-within', '--change-newer-than', '--newer', '--changed-after'], 'new\n'],
  [['--changed-before', '--change-older-than', '--older'], 'old\n'],
] as const) test(`time aliases ${flags.join(', ')}`, async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  await mkdirFusePath(fs, '/input');
  for (const [name, seconds] of [['old', 1], ['boundary', 2], ['new', 3]] as const) {
    await writeFuseFile(fs, '/input/' + name, new Uint8Array());
    await setattrFusePath(fs, '/input/' + name, { mtimeNs: BigInt(seconds) * 1_000_000_000n });
  }
  for (const flag of flags) assert.deepEqual(await search(fs, ['-I', flag + '=@2']), { exitCode: 0, stdout: expected, stderr: '' });
});

for (const [cutoff, nanoseconds] of [
  ['2024-01-01T00:00:00.000000002Z', 1704067200000000002n],
  ['2024-01-01T00:00:00.123456789Z', 1704067200123456789n],
  ['2024-01-01T05:30:00.123456789+05:30', 1704067200123456789n],
  ['2023-12-31T20:30:00.123456789-03:30', 1704067200123456789n],
  ['2024-01-01T00:00:00.001Z', 1704067200001000000n],
  ['1969-12-31T23:59:59.123456789Z', -876543211n],
] as const) test(`time filters preserve strict nanosecond boundaries at ${cutoff}`, async t => {
  const core = createMemoryFuseFileSystem(); t.after(() => core.destroy());
  await mkdirFusePath(core, '/input');
  for (const [name, offset] of [['before', -1n], ['equal', 0n], ['after', 1n]] as const) {
    await writeFuseFile(core, '/input/' + name, new Uint8Array());
    await setattrFusePath(core, '/input/' + name, { mtimeNs: nanoseconds + offset });
  }
  const fs = { ...core, async open() { assert.fail('time filters must not read file contents'); } };
  assert.deepEqual(await search(fs, ['-I', '--changed-before', cutoff]), { exitCode: 0, stdout: 'before\n', stderr: '' });
  assert.deepEqual(await search(fs, ['-I', '--changed-within', cutoff]), { exitCode: 0, stdout: 'after\n', stderr: '' });
});

test('override controls affect matching, links, display and VCS ignores', async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  await mkdirFusePath(fs, '/input/.git', { recursive: true });
  await mkdirFusePath(fs, '/input/dir');
  await writeFuseFile(fs, '/input/dir/file.txt', new Uint8Array());
  await writeFuseFile(fs, '/input/.gitignore', new TextEncoder().encode('dir/\n'));
  await symlinkFusePath(fs, 'dir', '/input/link');
  assert.deepEqual(await search(fs, ['-I', '-g', '--regex', '-L', '--no-follow', '-a', '--relative-path', 'file[.]txt$']), { exitCode: 0, stdout: 'dir/file.txt\n', stderr: '' });
  assert.deepEqual(await search(fs, ['--no-ignore-vcs', '--ignore-vcs', '-t', 'f']), { exitCode: 0, stdout: '', stderr: '' });
  assert.deepEqual(await search(fs, ['--ignore-vcs', '--no-ignore-vcs', '-t', 'f']), { exitCode: 0, stdout: 'dir/file.txt\n', stderr: '' });
});

test('special type filters use directory types without opening payloads', async t => {
  const core = createMemoryFuseFileSystem(); t.after(() => core.destroy());
  await mkdirFusePath(core, '/input');
  for (const name of ['character', 'fifo', 'socket', 'file']) await writeFuseFile(core, '/input/' + name, new Uint8Array());
  const fs = { ...core, async readdir(...args: Parameters<typeof core.readdir>) {
    const page = await core.readdir(...args);
    return { ...page, entries: page.entries.map(entry => {
      const name = new TextDecoder().decode(entry.name);
      return { ...entry, type: name as FuseStat['type'] };
    }) };
  }, async open() { assert.fail('must not open special files'); } };
  for (const [aliases, expected] of [
    [['c', 'char-device'], 'character\n'], [['p', 'pipe'], 'fifo\n'],
    [['s', 'socket'], 'socket\n'], [['b', 'block-device'], ''], [['f', 'file'], 'file\n'],
  ] as const) for (const alias of aliases) assert.deepEqual(await search(fs, ['-I', '-t', alias]), { exitCode: 0, stdout: expected, stderr: '' });
});

test('owner filters resolve virtual identities and combine negated user/group tests', async t => {
  const core = createMemoryFuseFileSystem(); t.after(() => core.destroy());
  await mkdirFusePath(core, '/input'); await mkdirFusePath(core, '/etc');
  await writeFuseFile(core, '/etc/passwd', new TextEncoder().encode('alice:x:10:20::/:/bin/sh\n'));
  await writeFuseFile(core, '/etc/group', new TextEncoder().encode('team:x:20:\n'));
  for (const name of ['alice', 'bob', 'carol']) await writeFuseFile(core, '/input/' + name, new Uint8Array());
  const fs = { ...core, async lookup(...args: Parameters<typeof core.lookup>) {
    const entry = await core.lookup(...args), name = new TextDecoder().decode(args[1]);
    return entry.attr.type !== 'file' ? entry : { ...entry, attr: { ...entry.attr, uid: name === 'alice' ? 10 : 11, gid: name === 'carol' ? 21 : 20 } };
  } };
  for (const [owner, stdout] of [
    ['10', 'alice\n'], [':20', 'alice\nbob\n'], ['10:20', 'alice\n'],
    ['!10:20', 'bob\n'], [':!20', 'carol\n'], ['!10:!20', 'carol\n'],
    ['alice:team', 'alice\n'], ['!alice:team', 'bob\n'], ['10:', 'alice\n'],
  ]) assert.deepEqual(await search(fs, ['-I', '-o', owner!]), { exitCode: 0, stdout, stderr: '' });
  for (const owner of ['', ':', '!', '10:20:30', '4294967296', 'missing']) {
    const result = await search(fs, ['-I', '--owner=' + owner]);
    assert.equal(result.exitCode, 2, owner); assert.equal(result.stdout, ''); assert.ok(result.stderr.length > 0);
  }
});

for (const flag of ['--one-file-system', '--mount', '--xdev']) test(`${flag} stops at mounted roots but accepts explicit roots`, async t => {
  const root = createMemoryFuseFileSystem(), mounted = createMemoryFuseFileSystem();
  await mkdirFusePath(root, '/input/local', { recursive: true });
  await writeFuseFile(root, '/input/local/file', new Uint8Array());
  await writeFuseFile(mounted, '/foreign', new Uint8Array());
  await symlinkFusePath(root, 'mount', '/input/link');
  const fs = createMountFuseFileSystem([{ path: '/', core: root, readOnly: true }, { path: '/input/mount', core: mounted, readOnly: true }]);
  t.after(async () => { await fs.destroy(); await mounted.destroy(); await root.destroy(); });
  assert.deepEqual(await search(fs, ['-I', flag]), { exitCode: 0, stdout: 'link\nlocal/\nlocal/file\nmount/\n', stderr: '' });
  const followed = await search(fs, ['-I', '--show-errors', '-L', flag]);
  assert.equal(followed.exitCode, 0);
  assert.equal(followed.stdout, 'local/\nlocal/file\nmount/\n');
  assert.match(followed.stderr, /EACCES/); // Following links across mount domains remains forbidden.
  assert.deepEqual(await search(fs, ['-I', flag, '.', 'mount']), { exitCode: 0, stdout: 'mount/foreign\n', stderr: '' });
  assert.deepEqual(await search(fs, ['-I', '-t', 'f']), { exitCode: 0, stdout: 'local/file\nmount/foreign\n', stderr: '' });
});

for (const args of [['--owner', '0'], ['--mount']]) test(`synchronous searches defer metadata controls ${args.join(' ')}`, () => {
  assert.equal(evalSyncFd(['-I', ...args], '/input', () => ({ type: 'directory', size: 0, children: [{ name: 'file', type: 'file', size: 0 }] })), undefined);
});

for (const [args, attribute] of [[['-o', '0'], 'uid'], [['-o', ':0'], 'gid'], [['--mount'], 'dev'], [['--mount'], 'identityDomain']] as const)
test(`missing ${attribute} fails explicitly`, async t => {
  const core = createMemoryFuseFileSystem(); t.after(() => core.destroy());
  await mkdirFusePath(core, '/input');
  await writeFuseFile(core, '/input/file', new Uint8Array());
  const fs = { ...core, async lookup(...params: Parameters<typeof core.lookup>) {
    const entry = await core.lookup(...params), attr = { ...entry.attr };
    delete attr[attribute]; return { ...entry, attr };
  } };
  const result = await search(fs, ['-I', ...args]);
  assert.equal(result.exitCode, 1); assert.equal(result.stdout, '');
  assert.match(result.stderr, /unavailable/);
});

test('filesystem device boundaries do not read foreign directories and depth limits still apply', async t => {
  const core = createMemoryFuseFileSystem(); t.after(() => core.destroy());
  await mkdirFusePath(core, '/input/foreign', { recursive: true });
  await writeFuseFile(core, '/input/foreign/file', new Uint8Array());
  const input = await statFusePath(core, '/input');
  const fs = { ...core, async lookup(...params: Parameters<typeof core.lookup>) {
    const entry = await core.lookup(...params);
    return new TextDecoder().decode(params[1]) === 'foreign' ? { ...entry, attr: { ...entry.attr, dev: 1n } } : entry;
  }, async opendir(...params: Parameters<typeof core.opendir>) {
    assert.equal((await core.getattr(params[0])).ino, input.ino, 'only the search root can be opened');
    return core.opendir(...params);
  } };
  assert.deepEqual(await search(fs, ['-I', '--mount']), { exitCode: 0, stdout: 'foreign/\n', stderr: '' });
  assert.deepEqual(await search(core, ['-I', '--mount', '-d', '1']), { exitCode: 0, stdout: 'foreign/\n', stderr: '' });
});

test('named owner database reads are bounded and never fall back to host accounts', async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  await mkdirFusePath(fs, '/input'); await mkdirFusePath(fs, '/etc');
  await writeFuseFile(fs, '/input/file', new Uint8Array());
  const missing = await search(fs, ['-I', '-o', 'root']);
  assert.equal(missing.exitCode, 2); assert.equal(missing.stdout, ''); assert.match(missing.stderr, /unknown user/);
  await writeFuseFile(fs, '/etc/passwd', new Uint8Array(1_048_577));
  const oversized = await search(fs, ['-I', '-o', 'root']);
  assert.equal(oversized.exitCode, 1); assert.equal(oversized.stdout, ''); assert.match(oversized.stderr, /EFBIG/);
});
