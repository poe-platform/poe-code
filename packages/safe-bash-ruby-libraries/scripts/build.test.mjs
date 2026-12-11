import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { csv, kramdown, rexml, baseline } from '../dist/index.js';

test('Ruby selections carry real gems and share dependency loaders', async () => {
  assert.equal(kramdown.rexml, rexml.rexml);
  assert.ok(baseline.includes(csv));
  assert.deepEqual(Object.keys(csv), ['csv']);
  const files = await csv.csv();
  assert.ok(files.has('gems/csv-3.3.7/lib/csv.rb'));
  const specification = new TextDecoder().decode(files.get('specifications/csv-3.3.7.gemspec'));
  assert.ok(specification.includes('Gem::Specification.new'));
  assert.ok(specification.includes('3.3.7'));
});

test('selecting CSV excludes unselected PNG and template payloads', async () => {
  const result = await build({ stdin: { contents: "export { csv } from './dist/index.js'", resolveDir: fileURLToPath(new URL('../', import.meta.url)) },
    bundle: true, write: false, format: 'esm', platform: 'node', metafile: true });
  const inputs = Object.keys(result.metafile.inputs);
  const retained = Object.values(result.metafile.outputs).flatMap(output => Object.entries(output.inputs).filter(([, info]) => info.bytesInOutput > 0).map(([name]) => name));
  assert.ok(inputs.some(name => name.endsWith('/sources/csv.js')));
  assert.ok(!retained.some(name => name.endsWith('/sources/chunky_png.js') || name.endsWith('/sources/mustache.js')));
});
