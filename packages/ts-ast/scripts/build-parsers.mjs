import { build } from 'esbuild';
import { mkdir, writeFile, readFile, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('../', import.meta.url));
const languages = ['bash', 'c', 'cpp', 'c_sharp', 'dart', 'elixir', 'go', 'haskell', 'hcl',
  'java', 'kotlin', 'lua', 'markdown', 'nix', 'php', 'python', 'ruby', 'rust', 'scala', 'solidity', 'swift'];
await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
await build({
  stdin: {
    resolveDir: root,
    contents: `import { Parser, Language } from 'web-tree-sitter';
import { gunzipSync } from 'fflate';
import runtime from 'web-tree-sitter/web-tree-sitter.wasm';
${languages.map((name, i) => `import grammar${i} from 'tree-sitter-wasm/${name}/tree-sitter-${name}.wasm';`).join('\n')}
await Parser.init({ instantiateWasm(imports, receive) {
  const module = new WebAssembly.Module(gunzipSync(runtime));
  const instance = new WebAssembly.Instance(module, imports);
  receive(instance, module);
  return instance.exports;
} });
// Compile at module startup: Workers forbid compiling WASM during requests.
const languages = new Map();
${languages.map((name, i) => `languages.set('${name === 'c_sharp' ? 'csharp' : name}', Language.loadSync(new WebAssembly.Module(gunzipSync(grammar${i}))));`).join('\n')}
const parser = new Parser();
export function parse(source, language) {
  parser.setLanguage(languages.get(language));
  const tree = parser.parse(source);
  if (!tree) throw new Error('Parsing failed');
  return tree;
}`
  },
  bundle: true, platform: 'browser', format: 'esm', target: 'es2022', minify: true,
  // All bytes are embedded. Remove the upstream Node filesystem loading branch.
  define: { process: 'undefined', 'globalThis.process': 'undefined' },
  plugins: [{ name: 'compressed-grammars', setup(build) {
    build.onLoad({ filter: /\.wasm$/ }, async ({ path }) => ({ contents: gzipSync(await readFile(path), { level: 9 }), loader: 'binary' }));
  } }], outfile: root + 'dist/parsers.js',
});
await writeFile(root + 'dist/parsers.d.ts', `export interface SyntaxNode {
  type: string; startIndex: number; endIndex: number; isError: boolean; isMissing: boolean; isNamed: boolean;
  firstChild: SyntaxNode | null; nextSibling: SyntaxNode | null;
  fieldNameForChild(index: number): string | null;
}
export declare function parse(source: string, language: string): { rootNode: SyntaxNode; delete(): void };
`);
await copyFile(new URL('./LICENSE', import.meta.resolve('tree-sitter-wasm')), root + 'dist/GRAMMARS-LICENSE');
await copyFile(new URL('./LICENSE', import.meta.resolve('web-tree-sitter')), root + 'dist/TREE-SITTER-LICENSE');
