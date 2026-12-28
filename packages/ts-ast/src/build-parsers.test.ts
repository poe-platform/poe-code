import { expect, it } from 'vitest';
import { Volume, createFsFromVolume } from 'memfs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';

it('packs exact grammar bytes with Brotli while retaining precompiled Worker assets and licenses', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const wasm = Buffer.from('AGFzbQEAAAABBQFgAAF/AwIBAAcKAQZhbnN3ZXIAAAoGAQQAQSoL', 'base64');
  const volume = Volume.fromJSON({
    '/grammar.wasm': wasm,
    '/deps/tree-sitter-wasm/LICENSE': 'Grammar license',
    '/deps/web-tree-sitter/LICENSE': 'Tree-sitter license',
    [root + 'LICENSE.Brotli']: 'Brotli license'
  });
  const variants: string[] = [];
  const build = async (options: {
    outfile: string;
    loader: Record<string, string>;
    plugins: { setup(build: { onLoad(filter: unknown, load: (args: { path: string }) => Promise<{ contents: string }>): void }): void }[];
  }) => {
    variants.push(options.outfile);
    if (options.outfile.endsWith('parsers.workerd.js')) {
      expect(options.loader['.wasm']).toBe('copy');
      expect(options.plugins).toEqual([]);
      return;
    }
    let load!: (args: { path: string }) => Promise<{ contents: string }>;
    options.plugins[0]!.setup({ onLoad(_filter, handler) { load = handler; } });
    const result = await load({ path: '/grammar.wasm' });
    const restored = brotliDecompressSync(Buffer.from(result.contents, 'base64'));
    expect(restored).toEqual(wasm);
    expect((new WebAssembly.Instance(new WebAssembly.Module(restored)).exports.answer as () => number)()).toBe(42);
  };
  const scriptUrl = new URL('../scripts/build-parsers.mjs', import.meta.url).href;
  const source = readFileSync(new URL(scriptUrl), 'utf8');
  const script = source.slice(source.indexOf('\n\n') + 2)
    .split('import.meta.url').join('scriptUrl').split('import.meta.resolve').join('resolveModule');
  await runInNewContext(`(async () => {${script}})()`, {
    ...createFsFromVolume(volume).promises, build, URL, fileURLToPath, scriptUrl,
    brotliCompressSync, constants, resolveModule: (name: string) => `file:///deps/${name}/index.js`
  });
  expect(variants).toEqual([root + 'dist/parsers.js', root + 'dist/parsers.workerd.js']);
  for (const [file, content] of [['GRAMMARS', 'Grammar'], ['TREE-SITTER', 'Tree-sitter'], ['BROTLI', 'Brotli']]) {
    expect(volume.readFileSync(root + 'dist/' + file + '-LICENSE', 'utf8')).toBe(content + ' license');
  }
  expect(volume.existsSync(root + 'dist/parsers.d.ts')).toBe(true);
});
