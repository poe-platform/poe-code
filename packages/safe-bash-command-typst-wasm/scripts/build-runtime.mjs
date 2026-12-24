import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { x } from 'tar';
import { parse } from 'acorn';
import { generate } from 'astring';
import { interruptTypstLoops } from '../dist/wasm.js';

const target = new URL('../dist/runtime/', import.meta.url);
const sources = [
  ['https://registry.npmjs.org/@myriaddreamin/typst-ts-web-compiler/-/typst-ts-web-compiler-0.7.0.tgz',
    '07aa4e9a92632eba4898df1e09c9b91456e3c0c6e0ac8d44375979f2375e4cca'],
  ['https://static.crates.io/crates/typst-assets/typst-assets-0.14.2.crate',
    '5613cb719a6222fe9b74027c3625d107767ec187bff26b8fc931cf58942c834f'],
];
const revision = createHash('sha256').update(JSON.stringify(sources))
  .update(await readFile(new URL('../dist/wasm.js', import.meta.url)))
  .update(await readFile(new URL('./build-runtime.mjs', import.meta.url))).digest('hex');
let current;
try { current = JSON.parse(await readFile(new URL('sha256', target), 'utf8')); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
if (current?.revision === revision) {
  for (const [name, hash] of Object.entries(current.files)) {
    if (createHash('sha256').update(await readFile(new URL(name, target))).digest('hex') !== hash) throw new Error(`Typst asset integrity mismatch: ${name}`);
  }
} else {
  const extracted = new URL('../out/runtime-build/', import.meta.url);
  await rm(extracted, { recursive: true, force: true });
  await mkdir(extracted, { recursive: true });
  try {
    for (const [url, digest] of sources) {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Typst asset download failed: ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('Typst asset integrity mismatch');
      await pipeline(Readable.from([bytes]), x({ cwd: fileURLToPath(extracted) }));
    }
    await mkdir(target, { recursive: true });
    const files = {};
    const publish = async (name, bytes) => {
      await writeFile(new URL(name, target), bytes);
      files[name] = createHash('sha256').update(bytes).digest('hex');
    };
    await publish('typst.wasm', interruptTypstLoops(await readFile(new URL('package/pkg/typst_ts_web_compiler_bg.wasm', extracted))));
    const source = await readFile(new URL('package/pkg/typst_ts_web_compiler.mjs', extracted), 'utf8');
    const tree = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    for (const name of ['__wbg_get_imports', '__wbg_finalize_init']) {
      if (!tree.body.some(node => node.type === 'FunctionDeclaration' && node.id.name === name)) throw new Error(`Missing Typst binding ${name}`);
    }
    tree.body.push({ type: 'ExportNamedDeclaration', declaration: null, source: null,
      specifiers: [['__wbg_get_imports', 'createImports'], ['__wbg_finalize_init', 'initialize']].map(([local, exported]) => ({
        type: 'ExportSpecifier', local: { type: 'Identifier', name: local }, exported: { type: 'Identifier', name: exported },
      })) });
    await publish('compiler.mjs', generate(tree));
    const fontDirectory = new URL('typst-assets-0.14.2/files/fonts/', extracted);
    const fonts = (await readdir(fontDirectory)).filter(name => name.endsWith('.otf') || name.endsWith('.ttf')).sort();
    for (const name of fonts) await publish(name, await readFile(new URL(name, fontDirectory)));
    await publish('fonts.json', JSON.stringify(fonts));
    await publish('TYPOGRAPHY-NOTICE', await readFile(new URL('typst-assets-0.14.2/NOTICE', extracted)));
    await publish('APACHE-LICENSE', await readFile(new URL('typst-assets-0.14.2/LICENSE', extracted)));
    await writeFile(new URL('sha256', target), JSON.stringify({ revision, files }));
  } finally { await rm(extracted, { recursive: true, force: true }); }
}
