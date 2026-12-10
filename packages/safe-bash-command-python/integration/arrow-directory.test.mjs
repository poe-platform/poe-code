import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts/io';
import { createFetchTransport } from 'safe-bash-network-engine/fetch-transport';
import { createPythonExecutorCommands, createPythonPackageEnvironment } from '../dist/executor.js';
import { createNodePythonWorker } from '../dist/node.js';

const runtimeModuleURL = process.env.SAFE_BASH_PYODIDE_RUNTIME_URL
  ?? new URL('../../safe-bash/tests/integration/pyodide-runtime/node_modules/pyodide/pyodide.mjs', import.meta.url).href;

test('public Node executor lists and reopens Arrow partitioned datasets on FUSE', async t => {
  const storage = createMemoryFuseFileSystem();
  t.after(() => storage.destroy());
  await mkdirFusePath(storage, '/work');
  await mkdirFusePath(storage, '/tmp');
  const directories = new Set();
  let opened = 0;
  const fs = new Proxy(storage, {
    get(target, member) {
      const value = Reflect.get(target, member, target);
      if (typeof value !== 'function') return value;
      return async (...args) => {
        const result = await value.apply(target, args);
        if (member === 'opendir') { opened++; directories.add(result); }
        if (member === 'releasedir') directories.delete(args[1]);
        return result;
      };
    },
  });
  const environment = createPythonPackageEnvironment({
    authorize: request => ['cdn.jsdelivr.net', 'pypi.org', 'files.pythonhosted.org'].includes(new URL(request.url).hostname),
    transport: createFetchTransport(),
  });
  t.after(() => environment.dispose());
  const diagnostics = [];
  const [command] = createPythonExecutorCommands({
    environment, packages: ['pyarrow==22.0.0'],
    createWorker: () => createNodePythonWorker({ trustedPython: true, runtimeModuleURL }),
    onDiagnostic: event => diagnostics.push(String(event.cause)),
  });
  const script = `
from pathlib import Path
import ctypes, errno, os
libc = ctypes.CDLL(None, use_errno=True)
libc.opendir.argtypes = [ctypes.c_char_p]; libc.opendir.restype = ctypes.c_void_p
libc.readdir.argtypes = [ctypes.c_void_p]; libc.readdir.restype = ctypes.c_void_p
libc.rewinddir.argtypes = [ctypes.c_void_p]; libc.rewinddir.restype = None
libc.closedir.argtypes = [ctypes.c_void_p]; libc.closedir.restype = ctypes.c_int
root = Path('/work/retained 日本語'); root.mkdir()
(root / 'kept').write_bytes(b'old')
(root / 'removed').write_bytes(b'gone')
inode = (root / 'kept').stat().st_ino
directory = libc.opendir(os.fsencode(root))
assert directory, ctypes.get_errno()
root.rename('/work/moved')
root.mkdir(); (root / 'replacement').write_bytes(b'new')
Path('/work/moved/removed').unlink()
def scan(directory):
 entries = {}
 while True:
  ctypes.set_errno(0)
  entry = libc.readdir(directory)
  if not entry:
   assert ctypes.get_errno() == 0, ctypes.get_errno()
   return entries
  name = os.fsdecode(ctypes.string_at(entry + 19))
  if name not in ['.', '..']: entries[name] = ctypes.c_uint64.from_address(entry).value
assert scan(directory) == {'kept': inode}
libc.rewinddir(directory)
assert scan(directory) == {'kept': inode}
assert libc.closedir(directory) == 0
assert not libc.opendir(b'/work/moved/kept')
assert ctypes.get_errno() == errno.ENOTDIR
assert not libc.opendir(b'/work/missing')
assert ctypes.get_errno() == errno.ENOENT
import pyarrow as pa, pyarrow.dataset as ds, pyarrow.fs as pafs
root = Path('/work/日本語 arrow'); root.mkdir()
table = pa.table({'id': range(10), 'part': ['a', 'b'] * 5})
dataset = root / 'dataset'
ds.write_dataset(table, dataset, format='parquet', partitioning=['part'])
fs = pafs.LocalFileSystem()
assert fs.get_file_info(str(dataset)).type == pafs.FileType.Directory
for recursive in [False, True]:
 entries = fs.get_file_info(pafs.FileSelector(str(dataset), recursive=recursive))
 actual = {str(Path(entry.path).relative_to(dataset)): entry.type for entry in entries}
 expected = {'a': pafs.FileType.Directory, 'b': pafs.FileType.Directory}
 if recursive:
  expected.update({'a/part-0.parquet': pafs.FileType.File, 'b/part-0.parquet': pafs.FileType.File})
 assert actual == expected, actual
restored = ds.dataset(dataset, format='parquet', partitioning=['part']).to_table().sort_by('id')
assert restored.select(table.column_names).equals(table)
empty = root / '空'; empty.mkdir()
assert fs.get_file_info(pafs.FileSelector(str(empty), recursive=True)) == []
assert fs.get_file_info(pafs.FileSelector(str(root / 'missing'), allow_not_found=True)) == []
for path, expected_error in [(root / 'missing', FileNotFoundError), (dataset / 'a/part-0.parquet', NotADirectoryError)]:
 try: fs.get_file_info(pafs.FileSelector(str(path)))
 except expected_error: pass
 else: raise AssertionError('selector accepted invalid directory: ' + str(path))
print('Arrow selectors and dataset roundtrip passed')
`;
  let stdout = '', stderr = '';
  const result = await command.execute({
    command: 'python', args: ['-c', script], cwd: '/work', env: { HOME: '/work' }, fs,
    signal: AbortSignal.timeout(120000), stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr + diagnostics.join('\n'));
  assert.equal(stdout, 'Arrow selectors and dataset roundtrip passed\n');
  assert.ok(opened > 0);
  assert.equal(directories.size, 0, 'executor must release all retained directory handles');
});
