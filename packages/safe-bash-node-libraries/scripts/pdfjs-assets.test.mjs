import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';
import { runInNewContext } from 'node:vm';

test('PDF.js ships ready virtual fonts and binary CMaps matching its upstream pin', async () => {
  const { default: assets } = await import('@poe-platform/safe-bash-node-libraries/pdfjs-dist/assets');
  const require = createRequire(import.meta.url);
  const upstream = dirname(require.resolve('pdfjs-dist/package.json'));
  const paths = [];
  const notices = await readFile(new URL('../dist/LICENSES.txt', import.meta.url), 'utf8');
  for (const directory of ['standard_fonts', 'cmaps']) {
    for (const name of await readdir(join(upstream, directory))) {
      if (name.toLowerCase().startsWith('license')) {
        assert.ok(notices.includes(await readFile(join(upstream, directory, name), 'utf8')), name);
      }
      if (!name.endsWith('.ttf') && !name.endsWith('.pfb') && !name.endsWith('.bcmap')) continue;
      const path = `${directory}/${name}`;
      paths.push(path);
      assert.ok(assets[path] instanceof Uint8Array, path);
      assert.deepEqual(assets[path], new Uint8Array(await readFile(join(upstream, path))), path);
    }
  }
  assert.deepEqual(Object.keys(assets).sort(), paths.sort());
  assert.ok(assets['standard_fonts/LiberationSans-Regular.ttf']);
  assert.ok(assets['cmaps/90ms-RKSJ-H.bcmap']);
  assert.ok(assets['cmaps/Adobe-Japan1-UCS2.bcmap']);
});

test('PDF.js assets work in browser bundles and stay out of ordinary library selections', async () => {
  for (const selection of ['pdfjs-dist/assets', 'pdfjs-dist', 'pdf-lib']) {
    const result = await build({
      stdin: { contents: `export { default } from '@poe-platform/safe-bash-node-libraries/${selection}';`, resolveDir: new URL('..', import.meta.url).pathname },
      bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'bundle', metafile: true,
    });
    const included = Object.keys(Object.values(result.metafile.outputs)[0].inputs);
    assert.equal(included.some(name => name.endsWith('/pdfjs-assets.js')), selection.endsWith('/assets'));
    if (selection.endsWith('/assets')) {
      const assets = runInNewContext(result.outputFiles[0].text + '; bundle.default');
      const { default: expected } = await import('@poe-platform/safe-bash-node-libraries/pdfjs-dist/assets');
      for (const [path, bytes] of Object.entries(assets)) assert.deepEqual(Array.from(bytes), Array.from(expected[path]), path);
    }
  }
});
