import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

test('WASM build uses the published artifact and decodes every byte without Cargo', () => {
  const source = readFileSync(new URL('../scripts/build-wasm.mjs', import.meta.url), 'utf8');
  const script = source.split('\n').filter(line => !line.startsWith('import ')).join('\n')
    .split('import.meta.url').join('scriptUrl').split('import.meta.resolve').join('resolvePackage');
  const written = new Map<string, string | Uint8Array>();
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  const artifact = new URL('../../../node_modules/@poe-code/git-rust/dist/git_rust.wasm', import.meta.url);
  runInNewContext(script, {
    URL, scriptUrl: new URL('../scripts/build-wasm.mjs', import.meta.url).href,
    resolvePackage: (specifier: string) => {
      assert.equal(specifier, '@poe-code/git-rust/dist/git_rust.wasm');
      return artifact.href;
    },
    mkdirSync: (url: URL, options: { recursive: boolean }) => {
      assert.equal(url.href, new URL('../dist/', import.meta.url).href);
      assert.equal(options.recursive, true);
    },
    readFileSync: (url: URL) => {
      assert.equal(url.href, artifact.href);
      return bytes;
    },
    writeFileSync: (url: URL, content: string | Uint8Array) => written.set(url.pathname, content)
  });
  const generated = [...written.values()].find(value => typeof value === 'string');
  assert.equal(typeof generated, 'string');
  const js = (generated as string).split('export ').join('').split(': Uint8Array').join('');
  const result = runInNewContext(`${js}\nwasmBytes()`, { atob, Uint8Array });
  assert.deepEqual(Buffer.from(result), bytes);
  assert.deepEqual(written.get(new URL('../dist/git_rust.wasm', import.meta.url).pathname), bytes);
  assert.ok(!js.includes('Uint8Array.from(atob'), 'decode must avoid a callback for every WASM byte');
});
