import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createMemoryFuseFileSystem, createMountFuseFileSystem, createReadOnlyFuseFileSystem, mkdirFusePath, writeFuseFile, symlinkFusePath, readFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';
import { createPythonCommands } from './index.js';

async function fixture(t: TestContext) {
  const scratch = createMemoryFuseFileSystem(), remote = createMemoryFuseFileSystem();
  await mkdirFusePath(scratch, '/work');
  await mkdirFusePath(remote, '/src');
  await mkdirFusePath(remote, '/huge');
  await writeFuseFile(remote, '/src/answer.py', new TextEncoder().encode('answer = 42\n'));
  await symlinkFusePath(remote, '/missing', '/huge/symlink');
  const readOnly = createReadOnlyFuseFileSystem(remote);
  const fs = createMountFuseFileSystem([{ path: '/', core: scratch, readOnly: false }, { path: '/repo', core: readOnly, readOnly: false }]);
  t.after(async () => { await fs.destroy(); await readOnly.destroy(); await remote.destroy(); await scratch.destroy(); });
  const lookups: string[] = [], reads: number[] = [], listings: unknown[] = [];
  const lookup = remote.lookup, read = remote.read, readdir = remote.readdir;
  t.mock.method(remote, 'lookup', async (...args: Parameters<typeof lookup>) => {
    const name = new TextDecoder().decode(args[1]);
    assert.notEqual(name, 'huge', 'unrelated subtree accessed');
    lookups.push(name); return lookup(...args);
  });
  t.mock.method(remote, 'read', async (...args: Parameters<typeof read>) => { reads.push(args[3]); return read(...args); });
  t.mock.method(remote, 'readdir', async (...args: Parameters<typeof readdir>) => { listings.push(args[0]); return readdir(...args); });
  return { fs, scratch, remote, lookups, reads, listings, async run(source: string, overrides: Partial<CommandContext> = {}) {
    let stdout = '', stderr = '';
    const context: CommandContext = {
      command: 'python3', args: ['-c', source], cwd: '/work', fs, env: {},
      signal: new AbortController().signal, stdin: toByteSource(''), stdinIsDefault: true,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...overrides,
    };
    return { ...await createPythonCommands()[1]!.execute(context), stdout, stderr };
  } };
}

test('print does not enumerate or read a mounted repository with an unrelated symlink subtree', async t => {
  const f = await fixture(t);
  const result = await f.run('print(42)');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '42\n');
  assert.deepEqual(f.lookups, []);
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.listings, []);
});

test('AST parsing reads only the requested mounted source and imports use the exact virtual path', async t => {
  const f = await fixture(t);
  const parsed = await f.run('import ast\nsource = open("/repo/src/answer.py").read()\nassert isinstance(ast.parse(source).body[0], ast.Assign)\nprint(source, end="")');
  assert.equal(parsed.exitCode, 0, parsed.stderr);
  assert.equal(parsed.stdout, 'answer = 42\n');
  assert.deepEqual(f.listings, [], 'an explicit read must not list directories');
  assert.ok(f.reads.length > 0 && f.reads.every(size => size <= 65536));
  assert.ok(f.lookups.every(name => name === 'src' || name === 'answer.py'));
  const imported = await f.run('import sys\nsys.path.insert(0, "/repo/src")\nimport answer\nassert answer.__file__ == "/repo/src/answer.py"\nprint(answer.answer)');
  assert.equal(imported.exitCode, 0, imported.stderr);
  assert.equal(imported.stdout, '42\n');
});

test('readonly operations fail inside Python while scratch mutations and hardlinks take effect immediately', async t => {
  const f = await fixture(t);
  const result = await f.run(`import os, errno
for operation in [
 lambda: open('/repo/src/answer.py', 'wb'),
 lambda: open('/repo/new', 'w'),
 lambda: os.mkdir('/repo/newdir'),
 lambda: os.unlink('/repo/src/answer.py'),
 lambda: os.rmdir('/repo/src'),
 lambda: os.rename('/repo/src/answer.py', '/repo/renamed'),
 lambda: os.symlink('src/answer.py', '/repo/link'),
 lambda: os.link('/repo/src/answer.py', '/repo/hardlink'),
]:
 try: operation()
 except OSError as error: assert error.errno == errno.EROFS, repr(error)
 else: raise AssertionError('readonly mutation succeeded')
with open('/work/scratch', 'w') as file: file.write('scratch')
os.link('/work/scratch', '/work/alias')
os.rename('/work/scratch', '/work/renamed')
assert os.stat('/work/alias').st_ino == os.stat('/work/renamed').st_ino
print('checked')`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'checked\n');
  assert.equal(new TextDecoder().decode(await readFuseFile(f.scratch, '/work/renamed')), 'scratch');
  assert.equal(new TextDecoder().decode(await readFuseFile(f.remote, '/src/answer.py')), 'answer = 42\n');
});

test('lazy file descriptors retain reads across renames and bound transfers and simultaneous opens', async t => {
  const f = await fixture(t);
  let largestRead = 0, largestWrite = 0;
  const read = f.scratch.read, write = f.scratch.write!;
  t.mock.method(f.scratch, 'read', async (...args: Parameters<typeof read>) => { largestRead = Math.max(largestRead, args[3]); return read(...args); });
  f.scratch.write = async (...args: Parameters<typeof write>) => { largestWrite = Math.max(largestWrite, args[3].length); return write(...args); };
  const result = await f.run(`import os, errno
payload = b'x' * 200000
with open('data', 'wb') as f: assert f.write(payload) == len(payload)
with open('data', 'rb') as f:
 os.rename('data', 'renamed')
 assert f.read() == payload
for i in range(300):
 with open('renamed', 'rb') as f: assert f.read(1) == b'x'
files = []
try:
 for i in range(300): files.append(open('renamed', 'rb'))
except OSError as error: assert error.errno == errno.EMFILE
else: raise AssertionError('unbounded descriptors')
for f in files: f.close()
print('bounded')`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'bounded\n');
  assert.ok(largestRead > 0 && largestRead <= 65536);
  assert.ok(largestWrite > 0 && largestWrite <= 65536);
});
