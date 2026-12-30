import { build } from 'esbuild';
import { mkdir, writeFile, readFile, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants } from 'node:zlib';

const root = fileURLToPath(new URL('../', import.meta.url));
const languages = ['bash', 'c', 'cpp', 'c_sharp', 'dart', 'elixir', 'go', 'haskell', 'hcl',
  'java', 'kotlin', 'lua', 'markdown', 'nix', 'php', 'python', 'ruby', 'rust', 'scala', 'solidity', 'swift'];
await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
for (const workerd of [false, true]) await build({
  stdin: {
    resolveDir: root,
    contents: `import { Parser, Language } from 'web-tree-sitter';
${workerd ? '' : `import { decompress } from 'brotli/decompress';
function decode(text) {
  const binary = atob(text), bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new WebAssembly.Module(decompress(bytes));
}`}
import runtime from 'web-tree-sitter/web-tree-sitter.wasm';
${languages.map((name, i) => `import grammar${i} from 'tree-sitter-wasm/${name}/tree-sitter-${name}.wasm';`).join('\n')}
await Parser.init({ instantiateWasm(imports, receive) {
  const module = ${workerd ? 'runtime' : 'decode(runtime)'};
  const instance = new WebAssembly.Instance(module, imports);
  receive(instance, module);
  return instance.exports;
} });
// Keep the async runtime ready for the synchronous API; load grammars on first use.
const grammars = {
${languages.map((name, i) => `  ${name === 'c_sharp' ? 'csharp' : name}: grammar${i},`).join('\n')}
};
const languages = new Map();
let parser;
export function parse(source, language) {
  let grammar = languages.get(language);
  if (!grammar) {
    grammar = Language.loadSync(${workerd ? 'grammars[language]' : 'decode(grammars[language])'});
    languages.set(language, grammar);
  }
  parser ??= new Parser();
  parser.setLanguage(grammar);
  const tree = parser.parse(source);
  if (!tree) throw new Error('Parsing failed');
  return tree;
}`
  },
  bundle: true, platform: 'browser', format: 'esm', target: 'es2022', minify: true,
  // Workers receive precompiled modules; other environments decode embedded bytes on demand.
  // Remove the upstream Node filesystem loading branch.
  define: { process: 'undefined', 'globalThis.process': 'undefined' },
  plugins: workerd ? [] : [{ name: 'compressed-grammars', setup(build) {
    build.onLoad({ filter: /\.wasm$/ }, async ({ path }) => ({ contents: brotliCompressSync(await readFile(path), { params: {
      [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 24
    } }).toString('base64'), loader: 'text' }));
  } }], loader: { '.wasm': 'copy' },
  outfile: root + (workerd ? 'dist/parsers.workerd.js' : 'dist/parsers.js'),
});
await writeFile(root + 'dist/parsers.d.ts', `export interface SyntaxNode {
  type: string; startIndex: number; endIndex: number; isError: boolean; isMissing: boolean; isNamed: boolean;
  firstChild: SyntaxNode | null; nextSibling: SyntaxNode | null;
  child(index: number): SyntaxNode | null;
  fieldNameForChild(index: number): string | null;
}
export declare function parse(source: string, language: string): { rootNode: SyntaxNode; delete(): void };
`);
await copyFile(new URL('./LICENSE', import.meta.resolve('tree-sitter-wasm')), root + 'dist/GRAMMARS-LICENSE');
await copyFile(new URL('./LICENSE', import.meta.resolve('web-tree-sitter')), root + 'dist/TREE-SITTER-LICENSE');
await copyFile(new URL('../LICENSE.Brotli', import.meta.url), root + 'dist/BROTLI-LICENSE');
