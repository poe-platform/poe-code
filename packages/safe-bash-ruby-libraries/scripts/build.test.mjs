import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { csv, kramdown, rexml, baseline } from '../dist/index.js';

test('all Ruby loaders preserve gem bytes and return independently mutable Uint8Arrays', async () => {
  const hash = createHash('sha256');
  const loaders = Object.assign({}, ...baseline);
  assert.equal(Object.keys(loaders).length, 7);
  for (const load of Object.values(loaders)) {
    const first = await load();
    const second = await load();
    assert.notEqual(first, second);
    assert.deepEqual([...first.keys()], [...second.keys()]);
    for (const [path, bytes] of first) {
      const fresh = second.get(path);
      assert.equal(Object.getPrototypeOf(bytes), Uint8Array.prototype);
      assert.deepEqual(bytes, fresh);
      assert.notEqual(bytes.buffer, fresh.buffer);
      hash.update(path).update(bytes);
      if (bytes.length) {
        const original = fresh[0];
        bytes[0] ^= 255;
        assert.equal(fresh[0], original);
      }
    }
    assert.deepEqual(await load(), second);
  }
  assert.equal(hash.digest('hex'), '9f4a675146f6ff099d788e6b0ae2ab9760470faef96ce56bc8d3fcace8bed4e9');
});

test('Ruby selections carry real gems and share dependency loaders', async () => {
  assert.equal(kramdown.rexml, rexml.rexml);
  assert.ok(baseline.includes(csv));
  assert.deepEqual(Object.keys(csv), ['csv']);
  const files = await csv.csv();
  assert.ok(files.has('gems/csv-3.3.7/lib/csv.rb'));
  const specification = new TextDecoder().decode(files.get('specifications/csv-3.3.7.gemspec'));
  assert.ok(specification.includes('Gem::Specification.from_yaml'));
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
