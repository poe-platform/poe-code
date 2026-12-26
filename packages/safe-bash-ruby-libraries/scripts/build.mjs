import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { entries as tarEntries } from 'tar';
import { parse } from 'yaml';

const output = new URL('../dist/', import.meta.url);
const catalog = JSON.parse(await readFile(new URL('../gems.json', import.meta.url), 'utf8'));
await mkdir(new URL('sources/', output), { recursive: true });
const specifications = new Map();
const licenses = [];
async function entries(bytes) {
  const files = new Map();
  for await (const entry of tarEntries(bytes)) {
    if (entry.type === 'File') files.set(entry.path, await entry.bytes());
  }
  return files;
}
const literal = value => "'" + value.replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'";
const type = 'Readonly<Record<string, () => Promise<ReadonlyMap<string, Uint8Array>>>>';
for (const [name, pin] of Object.entries(catalog)) {
  const response = await fetch(`https://rubygems.org/downloads/${name}-${pin.version}.gem`);
  if (!response.ok) throw new Error(`Gem download failed: ${name} (${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== pin.sha256) throw new Error(`Gem integrity mismatch: ${name}`);
  const archive = await entries(bytes);
  const yaml = gunzipSync(archive.get('metadata.gz')).toString();
  const metadata = parse(yaml, { logLevel: 'silent' });
  if (metadata.name !== name || metadata.version.version !== pin.version || metadata.extensions.length) throw new Error(`Unsupported gem metadata: ${name}`);
  const dependencies = metadata.dependencies.filter(dependency => dependency.type === ':runtime');
  specifications.set(name, dependencies.map(dependency => dependency.name));
  const gemRoot = `gems/${name}-${pin.version}/`;
  const files = await entries(gunzipSync(archive.get('data.tar.gz')));
  if (name === 'rubyzip') {
    const path = 'lib/zip/file.rb';
    const source = new TextDecoder().decode(files.get(path));
    const chmod = '          ::File.chmod(@file_permissions, name) unless @create';
    if (!source.includes(chmod)) throw new Error('Rubyzip permission restoration step changed');
    files.set(path, Buffer.from(source.replace(chmod, `          begin
  ${chmod}
          rescue Errno::ENOSYS
            # WASI cannot restore permissions; the archive was already replaced.
          end`)));
  }
  const payload = [];
  for (const [path, content] of files) {
    if (path.split('/').some(part => !part || part === '.' || part === '..') || path.includes('\0')) throw new Error(`Invalid gem path: ${name}/${path}`);
    const filename = path.split('/').at(-1).toLowerCase();
    if (['license', 'copying', 'notice', 'copyright'].some(prefix => filename.startsWith(prefix))) licenses.push(`${name}@${pin.version} — ${path}\n\n${new TextDecoder().decode(content)}`);
    if ((name === 'mustache' && path.startsWith('test/')) || (name === 'chunky_png' && path.startsWith('spec/'))) continue;
    payload.push([gemRoot + path, content.toBase64()]);
  }
  const specification = `Gem::Specification.from_yaml(${literal(yaml)})\n`;
  payload.push([`specifications/${name}-${pin.version}.gemspec`, Buffer.from(specification).toString('base64')]);
  await writeFile(new URL(`sources/${name}.js`, output), `export const files = ${JSON.stringify(payload)};\n`);
}
for (const name of Object.keys(catalog)) {
  const dependencies = specifications.get(name);
  for (const dependency of dependencies) if (!Object.hasOwn(catalog, dependency)) throw new Error(`Unbundled dependency: ${name} requires ${dependency}`);
  const imports = dependencies.map((dependency, index) => `import dependency${index} from './${dependency}.js';`).join('\n');
  await writeFile(new URL(`${name}.js`, output), `${imports}\nexport default {${dependencies.map((_, index) => `...dependency${index},`).join('')} ${JSON.stringify(name)}: async () => new Map((await import('./sources/${name}.js')).files.map(([path, bytes]) => [path, new Uint8Array(Buffer.from(bytes, 'base64'))]))};\n`);
  await writeFile(new URL(`${name}.d.ts`, output), `declare const library: ${type};\nexport default library;\n`);
}
const selections = Object.keys(catalog).map(name => ({ name, exported: name.split('_').map((part, index) => index ? part[0].toUpperCase() + part.slice(1) : part).join('') }));
const imports = selections.map(({name, exported}) => `import ${exported} from './${name}.js';`).join('\n');
const names = selections.map(({exported}) => exported).join(', ');
await writeFile(new URL('index.js', output), `${imports}\nexport { ${names} };\nexport const baseline = [${names}];\n`);
await writeFile(new URL('index.d.ts', output), `${imports}\nexport { ${names} };\nexport declare const baseline: readonly ${type}[];\n`);
await writeFile(new URL('LICENSES.txt', output), licenses.join('\n\n'));
