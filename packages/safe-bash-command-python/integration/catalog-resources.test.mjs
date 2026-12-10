import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from '@poe-code/safe-fs/core';
import { readFuseDirectory } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts/io';
import { createFetchTransport } from 'safe-bash-network-engine/fetch-transport';
import { createPythonExecutorCommands, createPythonPackageEnvironment } from '../dist/executor.js';
import { createNodePythonWorker } from '../dist/node.js';
import { createPythonPackageManifestStore } from '../dist/manifest.js';

const runtimeModuleURL = process.env.SAFE_BASH_PYODIDE_RUNTIME_URL
  ?? new URL('../../safe-bash/tests/integration/pyodide-runtime/node_modules/pyodide/pyodide.mjs', import.meta.url).href;

for (const [name, version, resource, probe] of [
  ['affine-tests', '2.4.0', 'test_transform.py', "path = Path(loader.SITE_PACKAGES) / 'affine/tests/test_transform.py'\nassert len(path.read_bytes()) == 18859"],
  ['libheif', '1.12.0', 'libheif.so', "path = Path(loader.DSO_DIR) / 'libheif.so'\nassert path.read_bytes()[:4] == b'\\x00asm'"],
  ...[
    ['libgeos', '3.12.1', ['libgeos.so', 'libgeos_c.so']],
    ['libhdf5', '1.12.1', ['libhdf5.so', 'libhdf5_hl.so']],
  ].map(([name, version, libraries]) => [name, version, libraries[0], `
assert str(loader.DSO_DIR).startswith('/work/.python-install-')
for library in ${JSON.stringify(libraries)}:
 path = Path(loader.DSO_DIR) / library
 assert path.read_bytes()[:4] == b'\\x00asm', library
`]),
  ['libproj', '9.6.2', undefined, 'path = None'],
  ['astropy_iers_data-tests', '0.2026.4.1.15.5.49', '__init__.py', "path = Path(loader.SITE_PACKAGES) / 'astropy_iers_data/tests/__init__.py'\nassert len(path.read_bytes()) == 108"],
  ['bilby.cython-tests', '0.5.4', 'test_time.py', "path = Path(loader.SITE_PACKAGES) / 'bilby_cython/test/test_time.py'\nassert len(path.read_bytes()) == 2243"],
  ['Cartopy-tests', '0.25.0', 'test_util.py', "path = Path(loader.SITE_PACKAGES) / 'cartopy/tests/test_util.py'\nassert len(path.read_bytes()) == 17058"],
  ['ewah_bool_utils-tests', '1.3.0', 'test_ewah_bool_utils.py', "path = Path(loader.SITE_PACKAGES) / 'ewah_bool_utils/tests/test_ewah_bool_utils.py'\nassert len(path.read_bytes()) == 1255"],
]) {
  test(`metadata-free catalog ${name} survives environment reuse and cleans up caller storage`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const resourceInodes = new Set();
    let resourceReads = 0;
    const storage = new Proxy(fs, { get(target, key) {
      if (key === 'lookup') return async (...args) => {
        const entry = await target.lookup(...args);
        if (new TextDecoder().decode(args[1]) === resource) resourceInodes.add(entry.ino);
        return entry;
      };
      if (key === 'read') return async (...args) => {
        if (resourceInodes.has(args[0])) resourceReads++;
        return target.read(...args);
      };
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    await mkdirFusePath(fs, '/work');
    await mkdirFusePath(fs, '/tmp');
    const requests = [];
    const transport = createFetchTransport();
    const manifestStore = createPythonPackageManifestStore();
    t.after(() => manifestStore.dispose());
    const entries = new Map();
    const environment = createPythonPackageEnvironment({
      manifestStore, scope: name,
      cache: {
        async get(key) { return entries.get(key)?.slice(); },
        async set(key, value) { entries.set(key, value.slice()); },
      },
      authorize: request => ['cdn.jsdelivr.net', 'pypi.org', 'files.pythonhosted.org'].includes(new URL(request.url).hostname),
      transport: request => { requests.push(request.url); return transport(request); },
    });
    t.after(() => environment.dispose());
    async function run(packages, script) {
      const diagnostics = [];
      const [command] = createPythonExecutorCommands({
        environment, packages,
        createWorker: () => createNodePythonWorker({ trustedPython: true, runtimeModuleURL }),
        onDiagnostic: event => diagnostics.push(String(event.cause)),
      });
      let stdout = '', stderr = '';
      const result = await command.execute({
        command: 'python', args: Array.isArray(script) ? script : ['-c', script], cwd: '/work', env: { HOME: '/work' }, fs: storage,
        signal: AbortSignal.timeout(60000), stdin: toByteSource(''),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      return { ...result, stdout, error: stderr + diagnostics.join('\n') };
    }
    let requestCount;
    for (const packages of [[`${name}==${version}`], []]) {
      resourceReads = 0;
      const result = await run(packages, `
from pathlib import Path
from pyodide import _package_loader as loader
from importlib.metadata import distribution, PackageNotFoundError
try:
 distribution('${name}')
except PackageNotFoundError:
 pass
else:
 raise AssertionError('catalog resource acquired fabricated metadata')
${probe}
Path('/work/probe').write_bytes(path.read_bytes() if path else b'empty archive accepted')
print('resource available')
`);
      assert.equal(result.exitCode, 0, result.error);
      assert.match(result.stdout, /resource available/);
      if (name !== 'libproj') assert.ok(resourceReads > 0, 'installed resources are read through caller storage');
      const output = await readFuseFile(fs, '/work/probe');
      if (name === 'affine-tests') assert.equal(output.length, 18859);
      if (name === 'libheif') assert.deepEqual(output.slice(0, 4), Uint8Array.of(0, 97, 115, 109));
      if (name === 'libproj') assert.equal(new TextDecoder().decode(output), 'empty archive accepted');
      if (requestCount !== undefined) assert.equal(requests.length, requestCount, 'restore uses cached archives');
      requestCount = requests.length;
    }
    const conflict = await run([`${name}==${version}`, `${name}==0`], "print('must not execute')");
    assert.notEqual(conflict.exitCode, 0);
    assert.equal(conflict.stdout, '');
    const removal = await run([], ['-m', 'pip', 'uninstall', '-y', 'not-installed']);
    assert.equal(removal.exitCode, 0, removal.error);
    await environment.dispose();
    assert.deepEqual(await readFuseDirectory(fs, '/tmp'), [], 'environment retires installer storage');
    assert.deepEqual((await readFuseDirectory(fs, '/work')).map(entry => new TextDecoder().decode(entry.name)), ['probe']);
  });
}
