import { build } from 'esbuild';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { builtinModules, createRequire } from 'node:module';

const directory = new URL('../dist/', import.meta.url);
await mkdir(new URL('sources/', directory), { recursive: true });
const packageRoots = new Set();
const notices = [];
process.env.NODE_ENV = 'production';
const require = createRequire(import.meta.url);
const icons = JSON.parse(await readFile(resolve(require.resolve('react-icons'), '..', 'package.json'), 'utf8'));
const pdfWorker = 'pdfjs-dist/legacy/build/pdf.worker.mjs';
const pdfCanvas = 'pdfjs-dist/canvas';
const entries = { [pdfCanvas]: fileURLToPath(new URL('./pdfjs-canvas.mjs', import.meta.url)), 'react-dom/server': fileURLToPath(new URL('../src/react-dom-server.cjs', import.meta.url)), 'pdfjs-dist': 'pdfjs-dist/legacy/build/pdf.mjs' };
const jsx = ['react/jsx-runtime', 'react/jsx-dev-runtime'];
const libraries = ['pdf-lib', 'jszip', 'docx', 'pptxgenjs', 'react', ...jsx, 'react-dom/server', 'pdfjs-dist', pdfWorker, pdfCanvas,
  ...Object.keys(icons.exports).filter(name => name !== './package.json').map(name => name === '.' ? 'react-icons' : `react-icons/${name.slice(2)}`)];
const type = 'Readonly<Record<string, () => Promise<{ source: string; names: readonly string[] }>>>';
for (const name of libraries) {
  const entry = entries[name] ?? name;
  const filename = name.split('/').join('-');
  const contents = (name === 'pdfjs-dist' ? `globalThis.pdfjsWorker = require(${JSON.stringify(pdfWorker)});\n` : '') + `module.exports = require(${JSON.stringify(entry)});`;
  const result = await build({
    stdin: { contents, resolveDir: fileURLToPath(new URL('..', import.meta.url)) },
    bundle: true, write: false, format: 'cjs', platform: 'browser',
    target: 'es2022', minify: true, legalComments: 'external', metafile: true,
    conditions: ['edge-light'], define: { 'process.env.NODE_ENV': '"production"', 'import.meta.url': JSON.stringify('file:///virtual/node_modules/' + entry) },
    external: ['node:*', ...builtinModules, pdfCanvas, ...(name === pdfWorker ? [] : [pdfWorker])],
    supported: { 'dynamic-import': false },
    plugins: [{
      name: 'portable-library-links',
      setup(build) {
        if (name !== 'react') build.onResolve({ filter: /^react$/ }, () => ({ path: 'react', external: true }));
        if (name.startsWith('react-icons')) build.onResolve({ filter: /lib/ }, args => {
          if (args.path === '../lib' || args.path === './lib/index.js') return { path: 'react-icons/lib', external: true };
        });
        if (entry.startsWith('pdfjs-dist/')) build.onLoad({ filter: /\.mjs$/ }, async args => {
          const source = await readFile(args.path, 'utf8');
          const probe = 'if (typeof Response.prototype.bytes !== "function") {';
          if (!source.includes(probe)) throw new Error('PDF.js Response compatibility probe changed');
          return { contents: source.replaceAll('require("@napi-rs/canvas")', 'require("pdfjs-dist/canvas")').replace(probe, 'if (typeof Response !== "undefined" && typeof Response.prototype.bytes !== "function") {'), loader: 'js' };
        });
      },
    }],
    outfile: 'library.js',
  });
  const source = result.outputFiles.find(file => file.path.endsWith('/library.js'));
  if (!source) throw new Error(`Missing bundled library: ${name}`);
  const names = entry.endsWith('.mjs')
    ? Object.values((await build({ entryPoints: [require.resolve(entry)], bundle: false, write: false, format: 'esm', metafile: true, outfile: 'module.js' })).metafile.outputs)[0].exports
    : Object.keys(require(entry));
  await writeFile(new URL(`sources/${filename}.js`, directory), `export const names = ${JSON.stringify(names)};\nexport const source = ${JSON.stringify(source.text)};\n`);
  const dependencies = name === 'react' ? jsx : name.startsWith('react-icons') ? ['react', ...(name === 'react-icons/lib' ? [] : ['react-icons/lib'])]
    : name === 'react-dom/server' ? ['react'] : name === 'pdfjs-dist' ? [pdfWorker, pdfCanvas] : [];
  const imports = dependencies.map((dependency, index) => `import dependency${index} from './${dependency.split('/').join('-')}.js';`).join('\n');
  await writeFile(new URL(filename + '.js', directory), `${imports}\nexport default {${dependencies.map((_, index) => `...dependency${index},`).join('')} ${JSON.stringify(name)}: () => import('./sources/${filename}.js')};\n`);
  await writeFile(new URL(filename + '.d.ts', directory), `declare const library: ${type};\nexport default library;\n`);
  const comments = result.outputFiles.find(file => file.path.endsWith('.LEGAL.txt'));
  if (comments) notices.push(comments.text);
  for (const input of Object.keys(result.metafile.inputs)) {
    const parts = input.split('/');
    const index = parts.lastIndexOf('node_modules');
    if (index >= 0) packageRoots.add(resolve(...parts.slice(0, index + (parts[index + 1].startsWith('@') ? 3 : 2))));
  }
}
const catalogs = libraries.filter(name => name.startsWith('react-icons/'));
await mkdir(new URL('react-icons/', directory), { recursive: true });
for (const catalog of catalogs) {
  const source = `export { default } from '../${catalog.split('/').join('-')}.js';\n`;
  for (const extension of ['js', 'd.ts']) await writeFile(new URL(catalog + '.' + extension, directory), source);
}
const iconImports = ['react-icons', ...catalogs].map((name, index) => `import icons${index} from './${name.split('/').join('-')}.js';`).join('\n');
await writeFile(new URL('icons.js', directory), `${iconImports}\nexport default {${['react-icons', ...catalogs].map((_, index) => `...icons${index}`).join(',')}};\n`);
await writeFile(new URL('icons.d.ts', directory), `declare const library: ${type};\nexport default library;\n`);
const selections = { pdfLib: 'pdf-lib', pdfjs: 'pdfjs-dist', docx: 'docx', pptxgenjs: 'pptxgenjs', react: 'react', reactDom: 'react-dom-server', reactIcons: 'icons', jszip: 'jszip' };
const imports = Object.entries(selections).map(([name, file]) => `import ${name} from './${file}.js';`).join('\n');
const exports = `export { ${Object.keys(selections).join(', ')} };\n`;
await writeFile(new URL('index.js', directory), `${imports}\n${exports}export const baseline = [${Object.keys(selections).join(', ')}];\n`);
await writeFile(new URL('index.d.ts', directory), `${imports}\n${exports}export declare const baseline: readonly ${type}[];\n`);
const pdfRoot = resolve(require.resolve('pdfjs-dist/package.json'), '..');
const assets = [];
for (const folder of ['standard_fonts', 'cmaps']) {
  for (const name of (await readdir(resolve(pdfRoot, folder))).sort()) {
    if (name.endsWith('.ttf') || name.endsWith('.pfb') || name.endsWith('.bcmap')) assets.push(`${folder}/${name}`);
    else if (name.toLowerCase().startsWith('license')) notices.push(`pdfjs-dist/${folder}/${name}\n\n${await readFile(resolve(pdfRoot, folder, name), 'utf8')}`);
  }
}
await build({
  stdin: {
    contents: assets.map((path, index) => `import asset${index} from ${JSON.stringify('./' + path)};`).join('\n') +
      `\nexport default {${assets.map((path, index) => `${JSON.stringify(path)}: asset${index}`).join(',')}};\n`,
    resolveDir: pdfRoot,
  },
  bundle: true, platform: 'browser', format: 'esm', target: 'es2022', minify: true,
  loader: { '.ttf': 'binary', '.pfb': 'binary', '.bcmap': 'binary' },
  outfile: fileURLToPath(new URL('pdfjs-assets.js', directory)),
});
await writeFile(new URL('pdfjs-assets.d.ts', directory), 'declare const assets: Readonly<Record<string, Uint8Array>>;\nexport default assets;\n');
for (const root of [...packageRoots].sort()) {
  const manifest = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  for (const file of (await readdir(root)).sort()) {
    const name = file.toLowerCase();
    if (name.startsWith('license') || name.startsWith('copying') || name.startsWith('notice') || name.startsWith('copyright')) notices.push(`${manifest.name}@${manifest.version} — ${file}\n\n${await readFile(resolve(root, file), 'utf8')}`);
  }
}
await writeFile(new URL('LICENSES.txt', directory), notices.join('\n\n'));
