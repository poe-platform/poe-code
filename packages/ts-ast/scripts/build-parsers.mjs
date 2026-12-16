import { build } from 'esbuild';
import { mkdir, writeFile, readFile, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('../', import.meta.url));
const languages = ['bash', 'c', 'cpp', 'c_sharp', 'dart', 'elixir', 'go', 'haskell', 'hcl',
  'java', 'kotlin', 'lua', 'markdown', 'nix', 'php', 'python', 'ruby', 'rust', 'scala', 'solidity', 'swift'];
await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
for (const workerd of [false, true]) await build({
  stdin: {
    resolveDir: root,
    contents: `import { Parser, Language } from 'web-tree-sitter';
${workerd ? '' : "import { gunzipSync, strToU8 } from 'fflate';"}
import runtime from 'web-tree-sitter/web-tree-sitter.wasm';
${languages.map((name, i) => `import grammar${i} from 'tree-sitter-wasm/${name}/tree-sitter-${name}.wasm';`).join('\n')}
await Parser.init({ instantiateWasm(imports, receive) {
  const module = ${workerd ? 'runtime' : 'new WebAssembly.Module(gunzipSync(strToU8(atob(runtime), true)))'};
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
    grammar = Language.loadSync(${workerd ? 'grammars[language]' : 'new WebAssembly.Module(gunzipSync(strToU8(atob(grammars[language]), true)))'});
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
    build.onLoad({ filter: /\.wasm$/ }, async ({ path }) => ({ contents: gzipSync(await readFile(path), { level: 9 }).toString('base64'), loader: 'text' }));
  } }], loader: { '.wasm': 'copy' },
  outfile: root + (workerd ? 'dist/parsers.workerd.js' : 'dist/parsers.js'),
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
