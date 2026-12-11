import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadPythonLibraries, installPythonLibraries } from './libraries.js';

test('selected Python distributions deduplicate shared loaders and own their bytes', async () => {
  const bytes = Uint8Array.of(1, 2, 3);
  let calls = 0;
  const loader = async () => { calls++; return { file: 'example-1.0-py3-none-any.whl', bytes }; };
  const assets = await loadPythonLibraries([{ example: loader }, { example: loader }], 3, new AbortController().signal);
  assert.equal(calls, 1);
  bytes[0] = 255;
  assert.equal(assets.get('example')!.bytes[0], 1);
  await assert.rejects(loadPythonLibraries([{ example: loader }], 2, new AbortController().signal), /limit/);
  await assert.rejects(loadPythonLibraries([{ example: loader }, { example: async () => loader() }], 100, new AbortController().signal), /Conflicting/);
});

test('Python library loading can be canceled while a loader is stalled', async () => {
  const controller = new AbortController();
  const pending = loadPythonLibraries([{ stalled: () => new Promise(() => {}) }], 100, controller.signal);
  const reason = new Error('cancel load');
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
});

test('native wheels use only bundled bytes and the runtime downloader is restored', async () => {
  const original = async () => { throw new Error('network must not run'); };
  const manager = { downloadPackage: original as (...args: any[]) => Promise<Uint8Array> };
  const unpacked: unknown[] = [];
  const nativeBytes = Uint8Array.of(1), pureBytes = Uint8Array.of(2);
  const nativeFile = 'native-1-cp314-cp314-pyemscripten_2026_0_wasm32.whl';
  await installPythonLibraries({ version: '314.0.6',
    _api: { packageManager: manager, lockfile_packages: { native: { file_name: nativeFile } } },
    async loadPackage(names: string[]) {
      assert.deepEqual(names, ['native']);
      assert.equal(await manager.downloadPackage({ normalizedName: 'native' }), nativeBytes);
      await assert.rejects(manager.downloadPackage({ normalizedName: 'missing' }), /not bundled/);
    },
    unpackArchive(...args: unknown[]) { unpacked.push(args); },
    runPython() {},
  }, new Map([
    ['native', { file: nativeFile, bytes: nativeBytes }],
    ['example', { file: 'example-1-py3-none-any.whl', bytes: pureBytes }],
  ]));
  assert.equal(manager.downloadPackage, original);
  assert.deepEqual(unpacked, [[pureBytes, 'zip', { extractDir: '/lib/python3.14/site-packages' }]]);
});
