import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { loadPyodide } from 'pyodide';
import UTIF from 'utif';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createPythonCommands } from 'safe-bash-command-python';
import { createNodePythonWorker } from 'safe-bash-command-python/node';
import pillow from '../dist/pillow.js';

const fixture = await readFile(new URL('fixtures/tiff.json', import.meta.url), 'utf8');
const cases = JSON.parse(fixture).cases;
const source = await readFile(new URL('fixtures/tiff.py', import.meta.url), 'utf8');

// UTIF is independent of Pillow/libtiff. Check every strip and page, including
// requested compression, rather than accepting a self-consistent round trip.
function verify(outputs) {
  assert.equal(outputs.length, cases.length);
  for (const [index, data] of outputs.entries()) {
    const expected = cases[index];
    const bytes = Uint8Array.from(Buffer.from(data, 'base64')).buffer;
    const pages = UTIF.decode(bytes);
    assert.equal(pages.length, expected.pages);
    for (const [page, image] of pages.entries()) {
      assert.equal(image.t259[0], expected.tag, JSON.stringify(expected));
      UTIF.decodeImage(bytes, image);
      assert.equal(image.width, 6);
      assert.equal(image.height, 4);
      const pixels = UTIF.toRGBA8(image);
      const channels = expected.mode.length;
      const value = i => (i * 37 + page * 53) % 256;
      const rgba = new Uint8Array(6 * 4 * 4);
      for (let pixel = 0; pixel < 24; pixel++) {
        rgba.set(channels === 1 ? [value(pixel), value(pixel), value(pixel), 255]
          : [value(pixel * channels), value(pixel * channels + 1), value(pixel * channels + 2), channels === 4 ? value(pixel * channels + 3) : 255], pixel * 4);
      }
      assert.deepEqual(pixels, rgba, `${expected.mode}/${expected.pages}/${expected.compression}, page ${page}`);
    }
  }
}

test('independent TIFF reader verifies recorded native fixtures', () => verify(cases.map(item => item.data)));

for (const operation of ['read', 'write']) {
  test(`selected Pillow ${operation}s TIFF compression matrix offline in Pyodide`, { timeout: 30000 }, async t => {
    const runtime = await loadPyodide();
    t.mock.method(globalThis, 'fetch', () => assert.fail('TIFF qualification must stay offline'));
    const asset = await pillow.pillow();
    t.mock.method(runtime._api.packageManager, 'downloadPackage', async metadata => {
      assert.equal(metadata.normalizedName, 'pillow');
      assert.equal(asset.file, runtime._api.lockfile_packages.pillow.file_name);
      return asset.bytes;
    });
    const errors = [];
    await runtime.loadPackage('pillow', { messageCallback() {}, errorCallback: error => errors.push(error) });
    assert.deepEqual(errors, []);
    runtime.FS.writeFile('/fixtures.json', fixture);
    const outputs = JSON.parse(runtime.runPython(`operation = '${operation}'\n${source}`));
    if (operation === 'write') verify(outputs);
  });
}

test('published Python command reads and writes TIFF compression matrix offline', { timeout: 30000 }, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/fixtures.json', Buffer.from(fixture));
    const program = `operation = 'read'\n${source}\noperation = 'write'\n${source}\nprint(json.dumps(outputs))`;
    const values = createCommandArguments(['-c', program]);
    const stdout = [], stderr = [];
    const command = createPythonCommands({ libraries: [pillow],
      createWorker: () => createNodePythonWorker({ trustedPython: true,
        runtimeModuleURL: new URL('fixtures/offline-pyodide.mjs', import.meta.url).href,
        indexURL: new URL('.', import.meta.resolve('pyodide')).pathname }) })[0];
    const result = await command.execute({ command: 'python', args: values.args, argumentValues: values, fs, cwd: '/', env: {},
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(30000) });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    verify(JSON.parse(Buffer.concat(stdout).toString()));
  } finally { await fs.destroy(); }
});
