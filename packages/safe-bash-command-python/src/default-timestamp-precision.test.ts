import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createPythonCommands } from './index.js';

// Recorded native CPython results for os.utime(ns=...), retained as decimal strings.
const times = [
  ['1700000200000000000', '1700000300000000000'],
  ['1700000200123000000', '1700000300987000000'],
  ['1700000200123456789', '1700000300987654321'],
] as const;

for (const write of [false, true]) {
  test(`default Python ${write ? 'writes' : 'reads'} exact timestamps for files and links with direct and dir_fd paths`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, '/work');
    await mkdirFusePath(fs, '/work/target-dir');
    await writeFuseFile(fs, '/work/target-file', new Uint8Array());
    const targets = ['/work/target-file', '/work/target-dir'];
    const targetsBefore = await Promise.all(targets.map(path => statFusePath(fs, path)));
    const cases = [];
    const before = [];
    for (const kind of ['file', 'file-link', 'directory-link', 'dangling-link']) {
      for (const viaFd of [false, true]) {
        for (const [atime, mtime] of times) {
          const name: string = `item${cases.length}`;
          const path = `/work/${name}`;
          if (kind === 'file') await writeFuseFile(fs, path, new Uint8Array());
          else await symlinkFusePath(fs, kind === 'file-link' ? 'target-file' : kind === 'directory-link' ? 'target-dir' : 'missing', path);
          if (!write) await setattrFusePath(fs, path, { atimeNs: BigInt(atime), mtimeNs: BigInt(mtime) }, { followFinal: false });
          before.push(await statFusePath(fs, path, { followFinal: false }));
          cases.push({ name, kind, viaFd, times: [atime, mtime] });
        }
      }
    }
    let stdout = '', stderr = '';
    const result = await createPythonCommands()[1]!.execute({
      command: 'python3', args: ['-c', `import json, os
cases = json.loads(${JSON.stringify(JSON.stringify(cases))})
directory = os.open('/work', os.O_RDONLY)
try:
 for case in cases:
  path = case['name'] if case['viaFd'] else '/work/' + case['name']
  options = {'dir_fd': directory} if case['viaFd'] else {}
  if ${write ? 'True' : 'False'}:
   os.utime(path, ns=tuple(map(int, case['times'])), follow_symlinks=case['kind'] == 'file', **options)
  stats = [os.lstat(path, **options), os.stat(path, follow_symlinks=False, **options)]
  if case['kind'] == 'file':
   stats.append(os.stat(path, **options))
   fd = os.open(path, os.O_RDONLY, **options)
   try: stats.append(os.fstat(fd))
   finally: os.close(fd)
  print(json.dumps([[str(s.st_atime_ns), str(s.st_mtime_ns)] for s in stats]))
finally: os.close(directory)
`],
      cwd: '/work', env: {}, fs, signal: new AbortController().signal,
      registerCleanup: cleanup => { t.after(cleanup); },
      stdin: toByteSource(''), stdinIsDefault: true,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, stderr }, { exitCode: 0, stderr: '' });
    assert.deepEqual(stdout.trim().split('\n').map(line => JSON.parse(line)),
      cases.map(item => Array.from({ length: item.kind === 'file' ? 4 : 2 }, () => item.times)));
    for (const [index, item] of cases.entries()) {
      const inode = await statFusePath(fs, `/work/${item.name}`, { followFinal: false });
      if (write) assert.deepEqual([inode.atimeNs?.toString(), inode.mtimeNs?.toString()], item.times, item.name);
      else assert.deepEqual(inode, before[index], 'reading metadata must not change the inode');
    }
    assert.deepEqual(await Promise.all(targets.map(path => statFusePath(fs, path))), targetsBefore);
    await assert.rejects(statFusePath(fs, '/work/missing'), { code: 'ENOENT' });
  });
}
