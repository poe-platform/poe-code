import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { unzipSync } from 'fflate';
import { wheelDependencies } from './wheel-metadata.mjs';

const output = new URL('../dist/', import.meta.url);
const catalog = JSON.parse(await readFile(new URL('../wheels.json', import.meta.url), 'utf8'));
const runtime = createRequire(import.meta.url)('pyodide/pyodide-lock.json');
await mkdir(new URL('sources/', output), { recursive: true });
const dependencies = new Map();
const licenses = [];
const type = 'Readonly<Record<string, () => Promise<{ readonly file: string; readonly bytes: Uint8Array }>>>';
for (const [name, pin] of Object.entries(catalog)) {
  const url = new URL(pin.url, new URL('../', import.meta.url));
  let bytes;
  if (url.protocol === 'file:') bytes = await readFile(url);
  else {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Wheel download failed: ${name} (${response.status})`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (createHash('sha256').update(bytes).digest('hex') !== pin.sha256) throw new Error(`Wheel integrity mismatch: ${name}`);
  const files = unzipSync(bytes);
  const required = wheelDependencies(name, pin, files, catalog);
  if (!pin.file.endsWith('-none-any.whl')) {
    const native = runtime.packages[name];
    if (native?.file_name !== pin.file || native.sha256 !== (pin.pyodideSha256 ?? pin.sha256)) throw new Error(`Native wheel does not match Pyodide: ${name}`);
    for (const dependency of native.depends) {
      if (!catalog[dependency]) throw new Error(`Unbundled native dependency: ${name} requires ${dependency}`);
      required.push(dependency);
    }
  }
  dependencies.set(name, [...new Set(required)]);
  for (const [path, data] of Object.entries(files)) {
    const filename = path.split('/').at(-1).toLowerCase();
    if (['license', 'copying', 'notice', 'copyright'].some(prefix => filename.startsWith(prefix))) licenses.push(`${name}@${pin.version} — ${path}\n\n${new TextDecoder().decode(data)}`);
  }
  await writeFile(new URL(`sources/${name}.js`, output), `export const bytes = ${JSON.stringify(bytes.toString('base64'))};\n`);
}
for (const [name, pin] of Object.entries(catalog)) {
  const required = dependencies.get(name);
  const imports = required.map((dependency, index) => `import dependency${index} from './${dependency}.js';`).join('\n');
  await writeFile(new URL(`${name}.js`, output), `${imports}
export default {${required.map((_, index) => `...dependency${index},`).join('')} ${JSON.stringify(name)}: async () => {
  const { bytes: source } = await import('./sources/${name}.js');
  if (typeof Uint8Array.fromBase64 === 'function') return {file: ${JSON.stringify(pin.file)}, bytes: Uint8Array.fromBase64(source)};
  const binary = atob(source);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return {file: ${JSON.stringify(pin.file)}, bytes};
}};
`);
  await writeFile(new URL(`${name}.d.ts`, output), `declare const library: ${type};\nexport default library;\n`);
}
const selections = Object.keys(catalog).map(name => ({ name, exported: name.split('-').map((part, index) => index ? part[0].toUpperCase() + part.slice(1) : part).join('') }));
const imports = selections.map(({name, exported}) => `import ${exported} from './${name}.js';`).join('\n');
const names = selections.map(({exported}) => exported).join(', ');
await writeFile(new URL('index.js', output), `${imports}\nexport { ${names} };\nexport const baseline = [${names}];\n`);
await writeFile(new URL('index.d.ts', output), `${imports}\nexport { ${names} };\nexport declare const baseline: readonly ${type}[];\n`);
await writeFile(new URL('LICENSES.txt', output), licenses.join('\n\n'));
