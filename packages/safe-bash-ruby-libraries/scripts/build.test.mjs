import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { csv, kramdown, rexml, mustache, chunkyPng, baseline } from '../dist/index.js';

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
  // Original pinned payloads, removing only Mustache's test/ and ChunkyPNG's spec/.
  // This also preserves the complete original gem specifications byte for byte.
  assert.equal(hash.digest('hex'), 'fa1ee57c37ba963b85e670ac8f9fd971c57689febfbc2159e583ce05fbd50afe');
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
