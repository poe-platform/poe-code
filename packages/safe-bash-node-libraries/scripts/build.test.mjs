import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { baseline, pdfLib, react, reactDom, reactIcons } from '../dist/index.js';
import fa from '../dist/react-icons/fa.js';

test('React consumers share their dependency loaders', () => {
  assert.equal(reactDom.react, react.react);
  assert.equal(reactIcons.react, react.react);
  assert.equal(fa.react, react.react);
  assert.equal(fa['react-icons/lib'], reactIcons['react-icons/lib']);
  assert.ok(baseline.includes(pdfLib));
});

test('a selected PDF bundle excludes office and icon payloads from the application', async () => {
  const result = await build({
    stdin: { contents: `export { pdfLib } from './dist/index.js';`, resolveDir: new URL('..', import.meta.url).pathname },
    bundle: true, write: false, platform: 'browser', format: 'esm', metafile: true,
  });
  const included = Object.values(result.metafile.outputs)[0].inputs;
  assert.ok(Object.keys(included).some(name => name.endsWith('/sources/pdf-lib.js')));
  for (const name of Object.keys(included)) {
    assert.ok(!name.includes('/sources/docx.') && !name.includes('/sources/react-icons-') && !name.includes('/sources/pdfjs-'), name);
  }
});

test('one icon catalog excludes other catalogs and PDF payloads', async () => {
  const result = await build({
    stdin: { contents: `export { default } from './dist/react-icons/fa.js';`, resolveDir: new URL('..', import.meta.url).pathname },
    bundle: true, write: false, platform: 'browser', format: 'esm', metafile: true,
  });
  const included = Object.keys(Object.values(result.metafile.outputs)[0].inputs);
  assert.ok(included.some(name => name.endsWith('/sources/react-icons-fa.js')));
  assert.ok(included.some(name => name.endsWith('/sources/react.js')));
  assert.ok(!included.some(name => name.includes('/sources/react-icons-gi.') || name.includes('/sources/pdf-lib.')));
});
