import assert from 'node:assert/strict';
import test from 'node:test';
import { Fd, wasi as defs } from '@bjorn3/browser_wasi_shim';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, statFusePath, symlinkFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';
import { bindFileOutputBudget } from 'safe-bash-contracts/filesystem-output-budget';
import { defaultPythonWorkerSource } from './default-worker.js';
import { createPythonCommands } from './index.js';

function fixture(type = 'file') {
  const calls: unknown[][] = [];
  const source = defaultPythonWorkerSource.slice(defaultPythonWorkerSource.indexOf('  class CanonicalFd'), defaultPythonWorkerSource.indexOf('  class Stdin'));
  const Constructor = new Function('Fd', 'defs', 'request', 'Date', `${source}\nreturn CanonicalFd;`)(
    Fd, defs, (...args: unknown[]) => { calls.push(args); return { type }; }, { now: () => 1700000999000 },
  ) as new (path: string, directory: boolean) => Fd;
  return { fd: new Constructor('/work', true), calls };
}

test('WASI path timestamps preserve explicit, now and unchanged fields', () => {
  const atime = 1700000000000000000n, mtime = 1700000123000000000n;
  for (const [atimeFlag, expectedAtime] of [[0, null], [defs.FSTFLAGS_ATIM, 1700000000000], [defs.FSTFLAGS_ATIM_NOW, 1700000999000]] as const) {
    for (const [mtimeFlag, expectedMtime] of [[0, null], [defs.FSTFLAGS_MTIM, 1700000123000], [defs.FSTFLAGS_MTIM_NOW, 1700000999000]] as const) {
      const { fd, calls } = fixture();
      assert.equal(fd.path_filestat_set_times(1, 'file', atime, mtime, atimeFlag | mtimeFlag), 0);
      if (atimeFlag || mtimeFlag) assert.deepEqual(calls.at(-1), ['utimes', '/work/file', expectedAtime, expectedMtime]);
      else assert.deepEqual(calls, [['stat', '/work/file']], 'unchanged times still validate the path without mutating it');
    }
  }
});

test('WASI path timestamps reject conflicting flags before changing metadata', () => {
  for (const flags of [defs.FSTFLAGS_ATIM | defs.FSTFLAGS_ATIM_NOW, defs.FSTFLAGS_MTIM | defs.FSTFLAGS_MTIM_NOW, 16]) {
    const { fd, calls } = fixture();
    assert.equal(fd.path_filestat_set_times(1, 'file', 0n, 0n, flags), defs.ERRNO_INVAL);
    assert.deepEqual(calls, []);
  }
});

test('WASI no-follow timestamps never modify a symlink target', () => {
  const { fd, calls } = fixture('symlink');
  assert.equal(fd.path_filestat_set_times(0, 'link', 0n, 0n, defs.FSTFLAGS_MTIM), defs.ERRNO_NOTSUP);
  assert.deepEqual(calls, [['lstat', '/work/link']]);
  const ordinary = fixture();
  assert.equal(ordinary.fd.path_filestat_set_times(0, 'file', 0n, 0n, defs.FSTFLAGS_MTIM), 0);
  assert.deepEqual(ordinary.calls, [['lstat', '/work/file'], ['utimes', '/work/file', null, 0]]);
});

test('default Python updates file and directory timestamps and completes shutil.copytree', async () => {
  const fs = createMemoryFuseFileSystem();
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    await mkdirFusePath(fs, '/work');
    await mkdirFusePath(fs, '/work/tree');
    await writeFuseFile(fs, '/work/tree/one.txt', new TextEncoder().encode('original contents'));
    await symlinkFusePath(fs, 'tree/one.txt', '/work/link');
    let stderr = '', written = 0;
    const context: CommandContext = {
      command: 'python3', args: ['-c', `import os, shutil, time
times = (1700000000, 1700000123)
for path in ['tree/one.txt', 'tree']:
 os.utime(path, times)
 s = os.stat(path)
 assert (s.st_atime, s.st_mtime) == times, (path, s)
assert open('tree/one.txt').read() == 'original contents'
os.utime('link', (1700000200, 1700000300))
s = os.stat('tree/one.txt')
assert (s.st_atime, s.st_mtime) == (1700000200, 1700000300), s
os.utime('tree/one.txt', times)
before = time.time_ns()
os.utime('tree')
after = time.time_ns()
s = os.stat('tree')
assert before - 1000000 <= s.st_atime_ns <= after + 1000000, (before, s.st_atime_ns, after)
assert s.st_atime_ns == s.st_mtime_ns, s
os.utime('tree', times)
try:
 os.utime('missing', times)
except FileNotFoundError:
 pass
else:
 raise AssertionError('missing path accepted')
shutil.copytree('tree', 'copy')
for path in ['copy', 'copy/one.txt']:
 s = os.stat(path)
 assert (s.st_atime, s.st_mtime) == times, (path, s)
assert open('copy/one.txt').read() == 'original contents'
`],
      cwd: '/work', env: {}, fs, signal: new AbortController().signal,
      registerCleanup: cleanup => { cleanups.push(cleanup); },
      stdin: toByteSource(''), stdinIsDefault: true,
      stdout: { async write() { assert.fail('unexpected stdout'); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    };
    bindFileOutputBudget(context, sink => sink, async (bytes, write) => { written += bytes.length; return write(); });
    const result = await createPythonCommands()[1]!.execute(context);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    for (const path of ['/work/tree/one.txt', '/work/copy/one.txt']) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), 'original contents');
      assert.equal((await statFusePath(fs, path)).mtimeNs, 1700000123000000000n);
    }
    assert.equal(written, 17, 'only copied file contents consume the file output budget');
  } finally {
    for (const cleanup of cleanups) await cleanup();
    await fs.destroy();
  }
});
