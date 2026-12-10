import assert from 'node:assert/strict';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { createMemoryFuseFileSystem, createReadOnlyFuseFileSystem, createMountFuseFileSystem, scopeFuseFileSystem, PythonFileSystem, PythonStatTranslator, mkdirFusePath, writeFuseFile, readFuseFile, statFusePath, removeFusePath, linkFusePath } from '@poe-code/safe-fs/core';
import { FsError } from '../../../../safe-fs/src/contracts/errors.ts';
import { createQuotaFuseFileSystem } from '../../../../safe-fs/src/fs/quota/index.ts';

// Exercise the production worker and its native filesystem service.
async function run(context, script, afterOperation, configure) {
  const metadata = new PythonStatTranslator();
  let fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work');
  await mkdirFusePath(fs, '/tmp');
  fs = await configure?.(fs) ?? fs;
  const shared = new SharedArrayBuffer(1024 * 1024);
  const control = new Int32Array(shared, 0, 2);
  const bytes = new Uint8Array(shared, 8);
  const service = new PythonFileSystem(fs, { cwd: '/work' });
  const output = [];
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), { workerData: { shared, script } });
  context.after(async () => {
    await worker.terminate();
    await service.close();
  });
  worker.on('message', async ({ op, args }) => {
    if (!op || op === 'done') return;
    let result, failed = false;
    try {
      if (op === 'stdout' || op === 'stderr') { output.push(new TextDecoder().decode(Uint8Array.from(args[0]))); result = args[0].length; }
      else if (op === 'stdin') result = [];
      else {
        result = await service.dispatch({ op, args });
        if (['stat', 'lstat', 'fstat', 'directoryLookup'].includes(op)) result = metadata.translate(result);
        if (result instanceof Uint8Array) result = Array.from(result);
      }
      await afterOperation?.(fs, op, args);
    } catch (error) { failed = true; result = { code: error.code, message: error.message }; }
    const serialized = new TextEncoder().encode(JSON.stringify(result ?? null));
    assert.ok(serialized.length <= bytes.length);
    bytes.set(serialized);
    Atomics.store(control, 1, serialized.length);
    Atomics.store(control, 0, failed ? 2 : 1);
    Atomics.notify(control, 0);
  });
  await new Promise((resolve, reject) => {
    worker.on('error', reject);
    worker.on('message', message => {
      if (message.type === 'error') reject(new Error(message.message));
      if (message.op === 'done') message.exitCode === 0 ? resolve() : reject(new Error(output.join('')));
    });
  });
  return fs;
}

test('mount retains fstat identity after pathname is replaced', { timeout: 15000 }, async context => {
  await run(context, `import os, pathlib\nf = open('/work/original', 'w+b')\nf.write(b'old'); f.flush()\nos.unlink('/work/original')\npathlib.Path('/work/original').write_bytes(b'replacement')\nassert os.fstat(f.fileno()).st_size == 3, 'fstat followed replacement pathname'\nf.close()\n`);
});

for (const cached of [false, true]) for (const replacement of [false, true]) {
  test(`scandir retains inode after unlink: cached=${cached}, replacement=${replacement}`, { timeout: 15000 }, async context => {
    await run(context, `import os, pathlib
for root in ['/work', b'/work']:
 p = pathlib.Path('/work/data ü')
 p.write_bytes(b'payload')
 before = p.stat().st_ino
 with os.scandir(root) as cursor:
  entry = next(item for item in cursor if os.fsdecode(item.name) == p.name)
  assert isinstance(entry.name, type(root)) and isinstance(entry.path, type(root))
  ${cached ? 'assert entry.inode() == before' : 'pass'}
  p.unlink()
  ${replacement ? "p.write_bytes(b'replacement')" : 'pass'}
  assert entry.inode() == before, (entry.inode(), before)
  ${replacement ? 'assert entry.stat(follow_symlinks=False).st_ino != before' : `try:
   entry.stat(follow_symlinks=False)
  except FileNotFoundError:
   pass
  else:
   raise AssertionError('inode() must not populate the stat cache')`}
 assert entry.inode() == before
 if p.exists(): p.unlink()
`);
  });
}

test('scandir inode agrees with unchanged files, directories and symlinks', { timeout: 15000 }, async context => {
  await run(context, `import os, pathlib
pathlib.Path('/work/data').write_bytes(b'payload')
pathlib.Path('/work/directory').mkdir()
os.symlink('/work/data', '/work/link')
for root in ['/work', b'/work']:
 with os.scandir(root) as cursor:
  for entry in cursor:
   assert entry.inode() == os.lstat(entry.path).st_ino
   assert entry.inode() == entry.stat(follow_symlinks=False).st_ino
   if entry.is_symlink(): assert entry.inode() != entry.stat().st_ino
`);
});

test('scandir captures inode through its retained directory after the root is replaced', { timeout: 15000 }, async context => {
  await run(context, `import os, pathlib
root = pathlib.Path('/work/original'); root.mkdir()
(root / 'data').write_bytes(b'original')
before = (root / 'data').stat().st_ino
with os.scandir(root) as cursor:
 root.rename('/work/moved')
 root.mkdir(); (root / 'data').write_bytes(b'replacement')
 entry = next(cursor)
 assert entry.inode() == before
 assert entry.stat().st_ino != before
 cached = entry.stat()
 (root / 'data').unlink()
 assert entry.stat() is cached
 assert list(cursor) == []
assert entry.inode() == before
`);
});

test('read-only canonical wrapper rejects Python writes without changing content', { timeout: 15000 }, async context => {
  const fs = await run(context, `import pathlib\np = pathlib.Path('/work/kept')\nassert p.read_bytes() == b'original'\ntry:\n p.write_bytes(b'changed')\nexcept OSError as e:\n assert e.errno == 69\nelse:\n raise AssertionError('readonly write accepted')\n`, undefined, async fs => {
    await writeFuseFile(fs, '/work/kept', new TextEncoder().encode('original'));
    return createReadOnlyFuseFileSystem(fs);
  });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/work/kept')), 'original');
});

test('Python writes honor canonical memory byte quota', { timeout: 15000 }, async context => {
  const fs = await run(context, `import os\nf = os.open('/work/quota', os.O_CREAT | os.O_WRONLY)\nassert os.write(f, b'abcd') == 4\ntry:\n os.write(f, b'e')\nexcept OSError:\n pass\nelse:\n raise AssertionError('memory quota bypassed')\nos.close(f)\n`, undefined, async () => {
    const limited = createMemoryFuseFileSystem({ maxBytes: 4 });
    await mkdirFusePath(limited, '/work');
    return limited;
  });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/work/quota')), 'abcd');
});

test('Python operations use nested canonical mounts', { timeout: 15000 }, async context => {
  const mounted = createMemoryFuseFileSystem();
  await run(context, `import pathlib\np = pathlib.Path('/work/mounted/shared'); p.write_bytes(b'mounted')\nassert p.read_bytes() == b'mounted'\n`, undefined, async fs => createMountFuseFileSystem([{path:"/",core:fs,readOnly:false},{path:"/work/mounted",core:mounted,readOnly:false}]));
  assert.equal(new TextDecoder().decode(await readFuseFile(mounted, '/shared')), 'mounted');
});

test('Python filesystem calls consume the canonical scoped operation budget', { timeout: 15000 }, async context => {
  let operations = 0;
  await run(context, `import os\nfor i in range(100):\n try:\n  os.stat('/work')\n except OSError:\n  break\nelse:\n raise AssertionError('operation budget bypassed')\n`, undefined, async fs => scopeFuseFileSystem(fs, () => {
    if (++operations > 12) throw new FsError('EFBIG');
  }, new AbortController().signal));
  assert.equal(operations, 13);
});

test('operation budget refusal of a truncating open preserves canonical content', { timeout: 15000 }, async context => {
  let admitted = true;
  let original;
  await run(context, `import os\nos.close(os.open('/work/kept', os.O_RDONLY))\ntry:\n open('/work/kept', 'wb')\nexcept OSError:\n pass\nelse:\n raise AssertionError('exhausted budget admitted open')\n`, async (_fs, op) => {
    if (op === 'close') admitted = false;
  }, async fs => {
    original = fs;
    await writeFuseFile(fs, '/work/kept', new TextEncoder().encode('original'));
    return scopeFuseFileSystem(fs, () => { if (!admitted) throw new FsError('EFBIG'); }, new AbortController().signal);
  });
  assert.equal(new TextDecoder().decode(await readFuseFile(original, '/work/kept')), 'original');
});

test('canonical quota wrapper refuses descriptor growth without changing content', { timeout: 15000 }, async context => {
  let original;
  await run(context, `import errno\nwith open('/work/kept', 'ab', buffering=0) as stream:\n try:\n  stream.write(b'!')\n except OSError as e:\n  assert e.errno == errno.ENOSPC\n else:\n  raise AssertionError('quota descriptor limit bypassed')\n`, undefined, async fs => {
    original = fs;
    await writeFuseFile(fs, '/work/kept', new TextEncoder().encode('original'));
    return createQuotaFuseFileSystem(fs, { maxBytes: 8 });
  });
  assert.equal(new TextDecoder().decode(await readFuseFile(original, '/work/kept')), 'original');
});

test('distinct mounted identity scopes do not alias in Python samefile', { timeout: 15000 }, async context => {
  const left = createMemoryFuseFileSystem();
  const right = createMemoryFuseFileSystem();
  await writeFuseFile(left, '/file', Uint8Array.of(1));
  await writeFuseFile(right, '/file', Uint8Array.of(2));
  const a = await statFusePath(left, '/file');
  const b = await statFusePath(right, '/file');
  assert.equal(a.dev, b.dev);
  assert.equal(a.ino, b.ino);
  assert.notEqual(a.identityDomain, b.identityDomain);
  await run(context, `import os\nassert not os.path.samefile('/work/left/file', '/work/right/file'), 'distinct identity scopes collapsed'\n`, undefined,
    async fs => createMountFuseFileSystem([{path:"/",core:fs,readOnly:false},{path:"/work/left",core:left,readOnly:false},{path:"/work/right",core:right,readOnly:false}]));
});

test('mount ftruncate modifies the retained object after pathname is replaced', { timeout: 15000 }, async context => {
  await run(context, `import os, pathlib\nf = open('/work/original', 'w+b')\nf.write(b'old'); f.flush()\nos.unlink('/work/original')\npathlib.Path('/work/original').write_bytes(b'replacement')\nos.ftruncate(f.fileno(), 1)\nf.seek(0)\nassert f.read() == b'o', 'ftruncate did not resize retained object'\nassert pathlib.Path('/work/original').read_bytes() == b'replacement', 'ftruncate corrupted replacement'\nf.close()\n`);
});

test('mount append writes preserve append semantics despite preceding seek', { timeout: 15000 }, async context => {
  await run(context, `import pathlib\np = pathlib.Path('/work/append'); p.write_bytes(b'abc')\nwith p.open('a+b') as f:\n f.seek(0); f.write(b'd'); f.flush()\n assert f.tell() == 4\nassert p.read_bytes() == b'abcd'\n`);
});

test('Python utime preserves distinct access and modification times on the canonical file', { timeout: 15000 }, async context => {
  const fs = await run(context, `import os, pathlib
p = pathlib.Path('/work/archive timestamp ü'); p.write_bytes(b'content')
os.utime(p, (1600000000, 1700000000))
s = p.stat()
assert s.st_atime == 1600000000, s.st_atime
assert s.st_mtime == 1700000000, s.st_mtime
`);
  const stat = await statFusePath(fs, '/work/archive timestamp ü');
  assert.equal(stat.atimeNs, 1600000000000000000n);
  assert.equal(stat.mtimeNs, 1700000000000000000n);
});

test('absolute symlink targets stay in the canonical filesystem', { timeout: 15000 }, async context => {
  const fs = await run(context, `import os, pathlib\nos.symlink('/tmp', '/work/link')\npathlib.Path('/work/link/shared').write_bytes(b'canonical')\n`);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/tmp/shared')), 'canonical');
});

test('mount revalidates cached node type after another filesystem user replaces the entry', { timeout: 15000 }, async context => {
  await run(context, `import os, pathlib\np = pathlib.Path('/work/type'); p.write_bytes(b'file'); assert p.is_file()\npathlib.Path('/work/trigger').write_bytes(b'go')\nassert os.listdir('/work/type') == []\n`, async (fs, op, args) => {
    if (op === 'open' && args[0] === '/work/trigger') {
      await removeFusePath(fs, '/work/type');
      await mkdirFusePath(fs, '/work/type');
    }
  });
});


test('canonical filesystem errno codes reach Python unchanged', { timeout: 15000 }, async context => {
  await run(context, `import errno, os
for code in ['EAGAIN', 'EBADF', 'EBUSY', 'ECANCELED', 'EFBIG', 'EINTR', 'EINVAL', 'EIO', 'ELOOP', 'EMFILE', 'ENAMETOOLONG', 'ENFILE', 'ENOMEM', 'ENOSPC', 'ENOSYS', 'EPERM', 'EPIPE', 'ESPIPE', 'ETIMEDOUT', 'EXDEV']:
 try:
  os.stat('/work/error-' + code)
 except OSError as error:
  assert error.errno == getattr(errno, code), (code, error.errno)
 else:
  raise AssertionError('backend error swallowed: ' + code)
`, undefined, fs => new Proxy(fs, {
    get(target, property) {
      const value = Reflect.get(target, property);
      if (property === 'lookup') return async (parent, name, ...args) => {
        const decoded = new TextDecoder().decode(name);
        if (decoded.startsWith('error-')) throw new FsError(decoded.slice('error-'.length));
        return value.call(target, parent, name, ...args);
      };
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }));
});

test('same canonical storage mounted twice preserves Python identity', { timeout: 15000 }, async context => {
  const shared = createMemoryFuseFileSystem();
  await writeFuseFile(shared, '/file', Uint8Array.of(1));
  await linkFusePath(shared, '/file', '/alias');
  await run(context, `import os
assert os.path.samefile('/work/left/file', '/work/right/file')
assert os.path.samefile('/work/left/file', '/work/right/alias')
with open('/work/left/file', 'rb') as f:
 assert os.path.samestat(os.fstat(f.fileno()), os.stat('/work/right/alias'))
`, undefined, fs => createMountFuseFileSystem([{path:"/",core:fs,readOnly:false},{path:"/work/left",core:shared,readOnly:false},{path:"/work/right",core:shared,readOnly:false}]));
});

test('exclusive creation refuses existing files and dangling symlinks without mutation', { timeout: 15000 }, async context => {
  const fs = await run(context, `import errno, os, pathlib
pathlib.Path('/work/existing').write_bytes(b'kept')
os.symlink('/work/absent', '/work/dangling')
for path in ['/work/existing', '/work/dangling']:
 try:
  open(path, 'xb')
 except FileExistsError:
  pass
 else:
  raise AssertionError('exclusive creation overwrote ' + path)
assert pathlib.Path('/work/existing').read_bytes() == b'kept'
assert not pathlib.Path('/work/absent').exists()
`);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/work/existing')), 'kept');
});

test('exclusive nofollow creation accepts new files and refuses every existing entry', { timeout: 15000 }, async context => {
  await run(context, `import errno, os, pathlib
base = pathlib.Path('/work/exclusive ü'); base.mkdir()
(base / 'kept').write_bytes(b'original')
(base / 'directory').mkdir()
os.symlink(str(base / 'absent'), str(base / 'dangling'))
os.symlink(str(base / 'directory'), str(base / 'directory link'))
flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
for name in ['kept', 'directory', 'dangling', 'directory link']:
 try:
  os.close(os.open(base / name, flags, 0o600))
 except OSError as error:
  assert error.errno == errno.EEXIST, (name, error.errno)
 else:
  raise AssertionError('exclusive creation accepted existing entry: ' + name)
fd = os.open(base / 'fresh', flags, 0o600)
os.write(fd, b'created'); os.close(fd)
assert (base / 'fresh').read_bytes() == b'created'
assert (base / 'kept').read_bytes() == b'original'
assert not (base / 'absent').exists()
`);
});


test('duplicate Python descriptors share offset and survive closing the original', { timeout: 15000 }, async context => {
  await run(context, `import os, pathlib
pathlib.Path('/work/dup').write_bytes(b'abcdef')
f = os.open('/work/dup', os.O_RDONLY)
g = os.dup(f)
assert os.read(f, 2) == b'ab'
assert os.read(g, 2) == b'cd'
os.close(f)
assert os.read(g, 2) == b'ef'
os.close(g)
`);
});

test('Python fsync respects the canonical descriptor synchronization refusal', { timeout: 15000 }, async context => {
  await run(context, `import errno, os
f = os.open('/work/sync', os.O_CREAT | os.O_WRONLY)
try:
 os.fsync(f)
except OSError as error:
 assert error.errno == errno.ENOTSUP
else:
 raise AssertionError('unsupported durable sync reported success')
os.close(f)
`, undefined, fs => new Proxy(fs, {
    get(target, property) {
      if (property === 'fsync') return async () => { throw new FsError('ENOTSUP'); };
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }));
});


test('synchronous open refuses unsupported guarantees before truncating canonical bytes', { timeout: 15000 }, async context => {
  const fs = await run(context, `import errno, os, pathlib
p = pathlib.Path('/work/synchronized'); p.write_bytes(b'kept')
for flag in [os.O_SYNC, os.O_DSYNC]:
 try:
  os.open(str(p), os.O_WRONLY | os.O_TRUNC | flag)
 except OSError as error:
  assert error.errno == errno.ENOTSUP
 else:
  raise AssertionError('unsupported synchronization flag accepted')
 assert p.read_bytes() == b'kept'
`);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/work/synchronized')), 'kept');
});
