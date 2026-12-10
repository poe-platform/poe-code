import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from '@poe-code/safe-fs/core';
import { readFuseDirectory } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts/io';
import { createFetchTransport } from 'safe-bash-network-engine/fetch-transport';
import { createPythonExecutorCommands, createPythonPackageEnvironment } from '../dist/executor.js';
import { createPythonPackageManifestStore } from '../dist/manifest.js';
import { createNodePythonWorker } from '../dist/node.js';

// Real pinned-runtime acceptance, deliberately separate from the fast unit suite.
const runtimeModuleURL = process.env.SAFE_BASH_PYODIDE_RUNTIME_URL
  ?? new URL('../../safe-bash/tests/integration/pyodide-runtime/node_modules/pyodide/pyodide.mjs', import.meta.url).href;

for (const { name, version, script, filename, output, downloads, homeFiles = [] } of [
  {
    name: 'bitstring', version: '4.4.0', filename: 'byte', output: Uint8Array.of(13),
    downloads: ['bitstring-4.4.0', 'bitarray-3.8.1'],
    script: `
import importlib.metadata as metadata
from pathlib import Path
from bitstring import BitArray
assert metadata.version('bitstring') == '4.4.0'
# The canonical wheel still declares tibs, which the pinned catalog omits.
assert any(value.startswith('tibs') for value in metadata.requires('bitstring'))
assert metadata.version('bitarray') == '3.8.1'
value = BitArray(uint=13, length=8)
assert value.bin == '00001101'
with open('/work/byte', 'wb') as output: value.tofile(output)
assert Path('/work/byte').read_bytes() == bytes([13])
`,
  },
  ...[
    ['astropy', '7.2.0', ['.astropy']],
    ['galpy', '1.11.2', ['.astropy', '.galpyrc']],
  ].map(([name, version, homeFiles]) => ({
    name, version, homeFiles, filename: '星.txt', output: new TextEncoder().encode('1000.0'),
    downloads: [`${name}-${version}`, 'astropy_iers_data-'],
    script: `
import ${name}
import astropy, astropy_iers_data
from astropy import units as u
from pathlib import Path
assert ${name}.__version__ == '${version}'
assert astropy.__version__ == '7.2.0'
assert (1 * u.km).to_value(u.m) == 1000
path = Path('/work/星.txt')
path.write_text(str((1 * u.km).to_value(u.m)))
assert path.read_text() == '1000.0'
`,
  })),
]) {
test(`catalog ${name} resolves dependencies and writes files in fresh offline workers`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, '/work');
  await mkdirFusePath(fs, '/tmp');
  const entries = new Map();
  const cache = {
    async get(key) { return entries.get(key)?.slice(); },
    async set(key, value) { entries.set(key, value.slice()); },
  };
  const manifestStore = createPythonPackageManifestStore();
  t.after(() => manifestStore.dispose());
  const requests = [];
  const transport = createFetchTransport();
  let workers = 0;
  for (const offline of [false, true]) {
    const environment = createPythonPackageEnvironment({
      cache, manifestStore, scope: `catalog-${name}`, offline,
      authorize: request => ['cdn.jsdelivr.net', 'pypi.org', 'files.pythonhosted.org'].includes(new URL(request.url).hostname),
      transport: request => {
        assert.equal(offline, false, 'offline reuse must not call transport');
        requests.push(request.url);
        return transport(request);
      },
    });
    const diagnostics = [];
    const [command] = createPythonExecutorCommands({
      environment, packages: offline ? [] : [`${name}==${version}`],
      createWorker() { workers++; return createNodePythonWorker({ trustedPython: true, runtimeModuleURL }); },
      onDiagnostic: event => diagnostics.push(String(event.cause)),
    });
    let stdout = '', stderr = '';
    try {
      const result = await command.execute({
        command: 'python', args: ['-c', `${script}\nprint('file output passed')`], cwd: '/work', env: { HOME: '/work' }, fs,
        signal: AbortSignal.timeout(60000), stdin: toByteSource(''),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr + diagnostics.join('\n'));
      assert.match(stdout, /file output passed/);
      assert.deepEqual(await readFuseFile(fs, `/work/${filename}`), output);
    } finally {
      await environment.dispose();
    }
    assert.deepEqual(await readFuseDirectory(fs, '/tmp'), [], 'retire installation and index storage');
    assert.deepEqual((await readFuseDirectory(fs, '/work')).map(entry => entry.name).sort(Buffer.compare),
      [filename, ...homeFiles].map(name => new TextEncoder().encode(name)).sort(Buffer.compare));
  }
  assert.equal(workers, 2);
  for (const download of downloads) assert.ok(requests.some(url => url.includes(download)), download);
  assert.ok(!requests.some(url => url.includes('tibs')));
});
}

test('a same-name local wheel still enforces PyPI dependencies, newly selected extras and constraints', async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, '/work');
  const requests = [];
  const transport = createFetchTransport();
  const environment = createPythonPackageEnvironment({
    authorize: request => ['cdn.jsdelivr.net', 'pypi.org', 'files.pythonhosted.org'].includes(new URL(request.url).hostname),
    transport: request => { requests.push(request.url); return transport(request); },
  });
  t.after(() => environment.dispose());
  const diagnostics = [];
  const [command] = createPythonExecutorCommands({
    environment,
    createWorker: () => createNodePythonWorker({ trustedPython: true, runtimeModuleURL }),
    onDiagnostic: event => diagnostics.push(String(event.cause)),
  });
  async function run(args) {
    let stderr = '';
    const result = await command.execute({
      command: 'python', args, cwd: '/work', env: { HOME: '/work' }, fs,
      signal: AbortSignal.timeout(60000), stdin: toByteSource(''),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr + diagnostics.join('\n'));
  }
  await run(['-c', `
from pathlib import Path
from zipfile import ZipFile
with ZipFile('bitstring-4.4.0-py3-none-any.whl', 'w') as wheel:
 wheel.writestr('bitstring.py', 'local_fixture = True\\n')
 wheel.writestr('bitstring-4.4.0.dist-info/METADATA', 'Metadata-Version: 2.1\\nName: bitstring\\nVersion: 4.4.0\\nRequires-Dist: typing-extensions==4.16.0\\nProvides-Extra: feature\\nRequires-Dist: six==1.17.0; extra == "feature"\\n')
 wheel.writestr('bitstring-4.4.0.dist-info/WHEEL', 'Wheel-Version: 1.0\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n')
 wheel.writestr('bitstring-4.4.0.dist-info/RECORD', '')
Path('constraints.txt').write_text('six==1.16.0\\n')
`]);
  await run(['-m', 'pip', 'install', '--no-deps', './bitstring-4.4.0-py3-none-any.whl']);
  await run(['-c', 'import bitstring, importlib.util; assert bitstring.local_fixture; assert importlib.util.find_spec("typing_extensions") is None']);
  await run(['-m', 'pip', 'install', 'bitstring @ file:///work/bitstring-4.4.0-py3-none-any.whl']);
  await run(['-c', 'import typing_extensions, importlib.util; assert importlib.util.find_spec("six") is None']);
  await run(['-m', 'pip', 'install', 'bitstring[feature] @ file:///work/bitstring-4.4.0-py3-none-any.whl']);
  await run(['-c', 'import bitstring, six; assert bitstring.local_fixture; assert six.__version__ == "1.17.0"']);
  await assert.rejects(run(['-m', 'pip', 'install', '-c', 'constraints.txt', 'bitstring[feature] @ file:///work/bitstring-4.4.0-py3-none-any.whl']), /six|constraint|conflict/i);
  assert.ok(requests.some(url => new URL(url).hostname === 'files.pythonhosted.org'));
  assert.ok(!requests.some(url => url.includes('bitarray')), 'local wheels must not inherit catalog dependencies');
});
