import assert from 'node:assert/strict';
import test from 'node:test';
import { wasi as defs } from '@bjorn3/browser_wasi_shim';
import { createMemoryFuseFileSystem, statFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { defaultPythonWorkerSource } from './default-worker.js';
import { createPythonCommands } from './index.js';

test('default worker encodes all filestat fields at the WASI preview1 offsets', () => {
  const source = defaultPythonWorkerSource.slice(defaultPythonWorkerSource.indexOf('  const types ='), defaultPythonWorkerSource.indexOf('  function number('));
  const stat = new Function('defs', `${source}\nreturn stat;`)(defs) as (value: object) => defs.Filestat;
  const milliseconds = stat({ type: 'file', ino: 1, dev: 1, size: 0, atimeMs: 1234, mtimeMs: 5678, ctimeMs: 9012 });
  assert.deepEqual([milliseconds.atim, milliseconds.mtim, milliseconds.ctim], [1234000000n, 5678000000n, 9012000000n]);
  const value = stat({ type: 'file', ino: '1234567890123456789', dev: '9876543210987654321', nlink: 3,
    size: '1152921504606846979', atimeNs: '1234567890123456789', mtimeNs: '1234567891123456789', ctimeNs: '1234567892123456789',
    atimeMs: 1234, mtimeMs: 5678, ctimeMs: 9012 });
  // Distinct nonzero nanosecond sentinels also exercise every bit without a Number conversion.
  assert.deepEqual([value.atim, value.mtim, value.ctim], [1234567890123456789n, 1234567891123456789n, 1234567892123456789n]);
  const bytes = new Uint8Array(80).fill(0xa5);
  const view = new DataView(bytes.buffer);
  value.write_bytes(view, 8);
  for (const [offset, expected] of [
    [0, value.dev], [8, value.ino], [24, value.nlink], [32, value.size],
    [40, value.atim], [48, value.mtim], [56, value.ctim],
  ] as const) assert.equal(view.getBigUint64(8 + offset, true), expected, `field at ${offset}`);
  assert.equal(view.getUint8(24), defs.FILETYPE_REGULAR_FILE);
  assert.deepEqual(bytes.slice(0, 8), new Uint8Array(8).fill(0xa5));
  assert.deepEqual(bytes.slice(72), new Uint8Array(8).fill(0xa5));
});

test('default Python repeatedly reports canonical sizes and timestamps for path and descriptor stats', async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const expected = [];
  for (const [name, contents] of [['empty', ''], ['abc', 'abc'], ['five', '12345']] as const) {
    await writeFuseFile(fs, '/' + name, new TextEncoder().encode(contents));
    const stat = await statFusePath(fs, '/' + name);
    expected.push([name, contents.length, stat.mtimeNs?.toString(), stat.ctimeNs?.toString()]);
  }
  let stderr = '';
  const result = await createPythonCommands()[1]!.execute({
    command: 'python3', args: ['-c', `import os
for name, size, mtime, ctime in ${JSON.stringify(expected)}:
 with open(name, 'rb') as file:
  for _ in range(3):
   file.seek(0)
   assert len(file.read()) == size
   assert os.path.getsize(name) == size, (name, os.path.getsize(name), size)
   stats = [os.stat(name), os.lstat(name), os.fstat(file.fileno())]
   for stat in stats:
    assert stat.st_size == size, (name, stat)
    assert str(stat.st_mtime_ns) == mtime, (name, stat.st_mtime_ns, mtime)
    assert str(stat.st_ctime_ns) == ctime, (name, stat.st_ctime_ns, ctime)
    assert stat.st_atime_ns > 0
   assert len({(s.st_dev, s.st_ino, s.st_nlink) for s in stats}) == 1
`],
    cwd: '/', env: {}, fs, signal: new AbortController().signal,
    registerCleanup: cleanup => { t.after(cleanup); },
    stdin: toByteSource(''), stdinIsDefault: true,
    stdout: { async write() { assert.fail('unexpected stdout'); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, '');
});
