import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createPythonCommands } from './index.js';

// Recorded CPython 3.12 outputs. -P isolates PYTHONPATH from the launcher's
// implicit current directory; -E and -I leave the environment visible but unused.
for (const { name, pythonpath, flags = [], modules, paths } of [
  { name: 'relative import', pythonpath: 'lib', modules: ['library'], paths: ['/work/lib'] },
  { name: 'relative list', pythonpath: 'lib:more', modules: ['library', 'second'], paths: ['/work/lib', '/work/more'] },
  { name: 'mixed list', pythonpath: 'lib:/shared', modules: ['library', 'third'], paths: ['/work/lib', '/shared'] },
  { name: 'absolute import', pythonpath: '/work/lib', modules: ['library'], paths: ['/work/lib'] },
  { name: 'empty components', pythonpath: ':lib::', flags: ['-P'], modules: ['local', 'library'], paths: ['/work', '/work/lib'] },
  { name: 'empty value', pythonpath: '', flags: ['-P'], modules: [], paths: [] },
  { name: 'unset value', flags: ['-P'], modules: [], paths: [] },
  { name: 'safe path', pythonpath: 'lib', flags: ['-P'], modules: ['library'], paths: ['/work/lib'] },
  { name: 'without site', pythonpath: './lib:more/../lib', flags: ['-S', '-P'], modules: ['library'], paths: ['/work/lib', '/work/lib'] },
  { name: 'ignore environment', pythonpath: 'lib:/shared:', flags: ['-E', '-P'], modules: [], paths: [] },
  { name: 'isolated', pythonpath: 'lib:/shared:', flags: ['-I'], modules: [], paths: [] },
] satisfies { name: string; pythonpath?: string; flags?: string[]; modules: string[]; paths: string[] }[]) {
  test(`default Python resolves PYTHONPATH: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const directory of ['/work', '/work/lib', '/work/more', '/shared']) await mkdirFusePath(fs, directory);
      for (const path of ['/work/lib/library.py', '/work/more/second.py', '/shared/third.py', '/work/local.py']) {
        await writeFuseFile(fs, path, new TextEncoder().encode('value = 42\n'));
      }
      const source = `import importlib.util, json, os, sys
${modules.length ? 'import ' + modules.join(', ') : ''}
names = ${JSON.stringify(modules)}
print(json.dumps([os.environ.get('PYTHONPATH'), [${modules.map(name => name + '.value').join(', ')}], [path for path in sys.path if path.startswith(('/work', '/shared', '//'))]]))
if not names:
 assert importlib.util.find_spec('library') is None
 assert importlib.util.find_spec('third') is None
 assert importlib.util.find_spec('local') is None`;
      let stdout = '', stderr = '';
      const result = await createPythonCommands()[1]!.execute({
        command: 'python3', args: ['-B', ...flags, '-c', source], cwd: '/work',
        env: pythonpath === undefined ? {} : { PYTHONPATH: pythonpath }, fs,
        signal: new AbortController().signal, stdin: toByteSource(''), stdinIsDefault: true,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.deepEqual(JSON.parse(stdout), [pythonpath ?? null, modules.map(() => 42), paths]);
    } finally {
      await fs.destroy();
    }
  });
}

test('default Python keeps script, module and ZIP imports with relative PYTHONPATH', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work/lib', { recursive: true });
    await writeFuseFile(fs, '/work/lib/library.py', new TextEncoder().encode('value = 42\n'));
    await writeFuseFile(fs, '/work/runner.py', new TextEncoder().encode('import library; print(library.value)\n'));
    const setup = `import zipfile
with zipfile.ZipFile('app.zip', 'w') as archive:
 archive.writestr('__main__.py', 'import library; print(library.value)')
with zipfile.ZipFile('lib.zip', 'w') as archive:
 archive.writestr('library.py', 'value = 42')
print(42)`;
    for (const [args, pythonpath] of [
      [['-c', setup], 'lib'],
      [['runner.py'], 'lib'],
      [['-m', 'runner'], 'lib'],
      [['app.zip'], 'lib'],
      [['-c', 'import library; print(library.value)'], 'lib.zip'],
    ] as const) {
      let stdout = '', stderr = '';
      const result = await createPythonCommands()[1]!.execute({
        command: 'python3', args: ['-B', ...args], cwd: '/work', env: { PYTHONPATH: pythonpath }, fs,
        signal: new AbortController().signal, stdin: toByteSource(''), stdinIsDefault: true,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: '42\n', stderr: '' }, args.join(' '));
    }
  } finally {
    await fs.destroy();
  }
});
