import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { csv, kramdown, rexml, mustache, chunkyPng, baseline } from '../dist/index.js';

test('all Ruby loaders preserve selected payloads and return independently mutable Uint8Arrays', async () => {
  const hash = createHash('sha256');
  const specifications = createHash('sha256');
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
      if (path.startsWith('specifications/')) specifications.update(path).update(bytes);
      if (bytes.length) {
        const original = fresh[0];
        bytes[0] ^= 255;
        assert.equal(fresh[0], original);
      }
    }
    assert.deepEqual(await load(), second);
  }
  // Original gem specifications remain byte for byte identical to upstream.
  assert.equal(specifications.digest('hex'), 'e63f780f8c567d3e757e89f33902309321b707b0f85a04d5f03463d26e2b31d5');
  // Pinned payloads omit Mustache's test/ and ChunkyPNG's spec/ and adapt only
  // Rubyzip's permission restoration after replacing an existing archive.
  assert.equal(hash.digest('hex'), '8457750d3eeefba4a6b39b6b34feea39f36d7adff112cf08531745ae39d3000e');
});

for (const [name, version, load, excluded, bytes, retained] of [
  ['mustache', '1.1.3', mustache.mustache, 'test/', 125914, ['lib/mustache.rb', 'bin/mustache', 'LICENSE', 'README.md']],
  ['chunky_png', '1.4.0', chunkyPng.chunky_png, 'spec/', 288549, ['lib/chunky_png.rb', 'LICENSE', 'README.md']],
]) {
  test(`${name} excludes upstream tests and fixtures from its runtime payload`, async () => {
    const root = `gems/${name}-${version}/`;
    const files = await load();
    assert.ok(![...files.keys()].some(path => path.startsWith(root + excluded)));
    assert.equal([...files.values()].reduce((total, content) => total + content.byteLength, 0), bytes);
    for (const path of retained) assert.ok(files.has(root + path), path);
    assert.ok(files.has(`specifications/${name}-${version}.gemspec`));
  });
}

test('excluding upstream tests preserves all bundled license notices', async () => {
  const licenses = await readFile(new URL('../dist/LICENSES.txt', import.meta.url));
  assert.equal(createHash('sha256').update(licenses).digest('hex'), '801cabf0c951758e30e88a261b507c2f99c80557c6ba950003d414991771ccb9');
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
