import { build } from 'esbuild';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const directory = new URL('../dist/bundled-libraries/', import.meta.url);
await mkdir(directory, { recursive: true });
const loaders = [];
const packageRoots = new Set();
const notices = [];
// Match the production variant embedded in the guest when enumerating exports.
process.env.NODE_ENV = 'production';
const require = createRequire(import.meta.url);
const icons = JSON.parse(await readFile(resolve(require.resolve('react-icons'), '..', 'package.json'), 'utf8'));
const pdfWorker = 'pdfjs-dist/legacy/build/pdf.worker.mjs';
const entries = { 'react-dom/server': 'react-dom/server.edge', 'pdfjs-dist': 'pdfjs-dist/legacy/build/pdf.mjs' };
const libraries = ['#platform', 'pdf-lib', 'jszip', 'docx', 'pptxgenjs', 'react', 'react-dom/server', 'pdfjs-dist', pdfWorker,
  ...Object.keys(icons.exports).filter(name => name !== './package.json').map(name => name === '.' ? 'react-icons' : `react-icons/${name.slice(2)}`)];
for (const name of libraries) {
  const entry = entries[name] ?? name;
  const filename = name === '#platform' ? 'platform' : name.split('/').join('-');
  const contents = name === '#platform'
    ? `require('core-js/actual/structured-clone'); require('core-js/actual/url'); require('core-js/actual/dom-exception'); Object.assign(globalThis, require('web-streams-polyfill'));`
    : (name === 'pdfjs-dist' ? `globalThis.pdfjsWorker = require(${JSON.stringify(pdfWorker)});\n` : '') + `module.exports = require(${JSON.stringify(entry)});`;
  const result = await build({
    stdin: { contents, resolveDir: fileURLToPath(new URL('..', import.meta.url)) },
    bundle: true, write: false, format: 'cjs', platform: 'browser',
    target: 'es2022', minify: true, legalComments: 'external', metafile: true,
    conditions: ['edge-light'], define: { 'process.env.NODE_ENV': '"production"', 'import.meta.url': JSON.stringify('file:///virtual/node_modules/' + entry) },
    external: ['node:*', ...(name === 'react' ? [] : ['react']), ...(name === pdfWorker ? [] : [pdfWorker])],
    supported: { 'dynamic-import': false },
    plugins: [{
      name: 'portable-library-links',
      setup(build) {
        if (name.startsWith('react-icons')) build.onResolve({ filter: /lib/ }, args => {
          if (args.path === '../lib' || args.path === './lib/index.js') return { path: 'react-icons/lib', external: true };
        });
        if (entry.startsWith('pdfjs-dist/')) build.onLoad({ filter: /\.mjs$/ }, async args => {
          const source = await readFile(args.path, 'utf8');
          // Byte-backed PDF workflows do not require the Fetch Response constructor.
          const probe = 'if (typeof Response.prototype.bytes !== "function") {';
          if (!source.includes(probe)) throw new Error('PDF.js Response compatibility probe changed');
          return { contents: source.replace(probe, 'if (typeof Response !== "undefined" && typeof Response.prototype.bytes !== "function") {'), loader: 'js' };
        });
      },
    }],
    outfile: 'library.js',
  });
  const source = result.outputFiles.find(file => file.path.endsWith('/library.js'));
  if (!source) throw new Error(`Missing bundled library: ${name}`);
  // Only pinned build dependencies execute here. Guest scripts receive source
  // text, never the host modules used to enumerate their public export names.
  const names = name === '#platform' ? [] : entry.endsWith('.mjs')
    ? Object.values((await build({ entryPoints: [require.resolve(entry)], bundle: false, write: false, format: 'esm', metafile: true, outfile: 'module.js' })).metafile.outputs)[0].exports
    : Object.keys(require(entry));
  await writeFile(new URL(`${filename}.js`, directory), `export const names = ${JSON.stringify(names)};\nexport default ${JSON.stringify(source.text)};\n`);
  const comments = result.outputFiles.find(file => file.path.endsWith('.LEGAL.txt'));
  if (comments) notices.push(comments.text);
  for (const input of Object.keys(result.metafile.inputs)) {
    const parts = input.split('/');
    const index = parts.lastIndexOf('node_modules');
    if (index >= 0) packageRoots.add(resolve(...parts.slice(0, index + (parts[index + 1].startsWith('@') ? 3 : 2))));
  }
  loaders.push(`${JSON.stringify(name)}: () => import(${JSON.stringify(`./${filename}.js`)})`);
}
for (const root of [...packageRoots].sort()) {
  const manifest = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  for (const file of (await readdir(root)).sort()) {
    const name = file.toLowerCase();
    if (name.startsWith('license') || name.startsWith('copying') || name.startsWith('notice') || name.startsWith('copyright')) {
      notices.push(`${manifest.name}@${manifest.version} — ${file}\n\n${await readFile(resolve(root, file), 'utf8')}`);
    }
  }
}
await writeFile(new URL('LICENSES.txt', directory), notices.join('\n\n'));
await writeFile(new URL('index.js', directory), `const libraries = {${loaders.join(',\n')}};
export async function loadBundledLibrary(name) {
  if (Object.hasOwn(libraries, name)) return (await libraries[name]()).default;
}
export async function loadBundledLibraryExports(name) {
  if (Object.hasOwn(libraries, name)) return (await libraries[name]()).names;
}
`);
