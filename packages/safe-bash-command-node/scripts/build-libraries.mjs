import { build } from 'esbuild';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = new URL('../dist/bundled-libraries/', import.meta.url);
await mkdir(directory, { recursive: true });
const loaders = [];
const packageRoots = new Set();
const notices = [];
for (const name of ['pdf-lib', 'jszip', 'docx']) {
  const filename = name.split('/').join('-');
  const result = await build({
    stdin: { contents: `module.exports = require(${JSON.stringify(name)});`, resolveDir: fileURLToPath(new URL('..', import.meta.url)) },
    bundle: true, write: false, format: 'cjs', platform: 'browser',
    target: 'es2022', minify: true, legalComments: 'external', metafile: true,
    outfile: 'library.js',
  });
  const source = result.outputFiles.find(file => file.path.endsWith('/library.js'));
  if (!source) throw new Error(`Missing bundled library: ${name}`);
  await writeFile(new URL(`${filename}.js`, directory), `export default ${JSON.stringify(source.text)};\n`);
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
`);
