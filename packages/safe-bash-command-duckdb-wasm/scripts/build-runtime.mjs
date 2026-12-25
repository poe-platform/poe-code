import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { dirname, resolve } from 'node:path';
import { build } from 'esbuild';
import { interruptDuckdbLoops } from '../dist/wasm.js';

const upstream = dirname(fileURLToPath(import.meta.resolve('@duckdb/duckdb-wasm')));
const pins = {
  'duckdb-eh.wasm': '3abdec74989dcc54d2f2ea5621f611f3c45db1e7dff2f408476014d82beb2029',
  'duckdb-browser-blocking.mjs.map': 'b6e1975bf101c16700b652eee666c8df00f229335d2942620fda11a74799a866',
};
const files = {};
for (const [name, sha256] of Object.entries(pins)) {
  files[name] = await readFile(resolve(upstream, name));
  if (createHash('sha256').update(files[name]).digest('hex') !== sha256) throw new Error(`DuckDB asset checksum mismatch: ${name}`);
}
const map = JSON.parse(files['duckdb-browser-blocking.mjs.map'].toString());
let source = map.sourcesContent[map.sources.findIndex(name => name.endsWith('/duckdb-eh.js'))];
// Patch declarations in the hash-verified Emscripten source, preserving the
// upstream dynamic linker while limiting it to our bundled extension bytes.
const tree = ts.createSourceFile('duckdb.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const edits = [], patched = new Set();
function visit(node) {
  if (ts.isVariableDeclaration(node)) {
    const name = node.name.getText(tree);
    if (name === 'shouldRunNow') {
      const at = node.parent.parent.getStart(tree);
      edits.push([at, at, 'Object.assign(Module, { FS, ENV, SYSCALLS, mmapAlloc });\n']);
      patched.add(name);
    } else if (name === 'getTempRet0') {
      edits.push([node.initializer.getStart(tree), node.initializer.end,
        '() => { Module.duckdbCheckpoint(); return __emscripten_tempret_get(); }']);
      patched.add(name);
    } else if (name === 'loadWebAssemblyModule') {
      const at = node.initializer.body.getStart(tree) + 1;
      edits.push([at, at, '\nbinary = Module.duckdbExtensionBytes(libName);\n']);
      patched.add(name);
    }
  } else if (ts.isPropertyAssignment(node) && node.name.getText(tree) === '2547988') {
    edits.push([node.initializer.body.getStart(tree), node.initializer.body.end, `{
      const bytes = Module.duckdbExtensionBytes(UTF8ToString($0));
      const pointer = _malloc(bytes.length + 4);
      HEAPU32[pointer >>> 2] = bytes.length;
      HEAPU8.set(bytes, pointer + 4);
      return pointer;
    }`]);
    patched.add('extensionDownload');
  } else if (ts.isFunctionDeclaration(node) && node.name?.text === 'loadLibData') {
    edits.push([node.body.getStart(tree), node.body.end, '{ return Module.duckdbExtensionBytes(libName); }']);
    patched.add('loadLibData');
  }
  ts.forEachChild(node, visit);
}
visit(tree);
for (const statement of tree.statements) {
  if (ts.isIfStatement(statement) && statement.getText(tree).includes('module.exports = DuckDB')) edits.push([statement.getStart(tree), statement.end, '']);
}
if (patched.size !== 5) throw new Error('DuckDB glue declarations changed');
for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0])) source = source.slice(0, start) + replacement + source.slice(end);
source += '\nexport default DuckDB;\n';
const scratch = resolve('out/duckdb-build');
await mkdir(scratch, { recursive: true });
try {
  await writeFile(resolve(scratch, 'module.mjs'), source);
  // Reuse upstream binding sources without bundling its unused browser runtimes
  // or a second copy of the Emscripten engine and Arrow serializers.
  for (let index = 0; index < map.sources.length; index++) {
    const name = map.sources[index];
    if (!name.startsWith('../src/') || !name.endsWith('.ts')) continue;
    const target = resolve(scratch, name.slice(3));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, map.sourcesContent[index]);
  }
  await writeFile(resolve(scratch, 'bindings.mjs'), `
    export { DuckDBBindingsBase } from './src/bindings/bindings_base.ts';
    export { ResultStreamIterator } from './src/bindings/connection.ts';
    export { VoidLogger } from './src/log.ts';
    export { callSRet, dropResponseBuffers, readString } from './src/bindings/runtime.ts';
  `);
  await rm('dist/runtime', { recursive: true, force: true });
  await mkdir('dist/runtime', { recursive: true });
  const extensions = {};
  const extensionPins = {
    parquet: '4845705bbd69fc9ad52878d96a505c73cae4a6c509822079cc2413e5eb437f95',
    json: '993b19f7929cc305b2529c548f2842e8e7a5b112d1c88f31c84798b51901ca16',
    icu: 'ecdbbb29331f72103b8eb227db5792f186b191a4f7a359db8dda9919b0a736de',
  };
  for (const [name, sha256] of Object.entries(extensionPins)) {
    const url = `https://extensions.duckdb.org/v1.5.4/wasm_eh/${name}.duckdb_extension.wasm`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`DuckDB extension download failed: ${url} (${response.status})`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error(`DuckDB extension checksum mismatch: ${name}`);
    const instrumented = interruptDuckdbLoops(bytes);
    if (!WebAssembly.validate(instrumented)) throw new Error(`Instrumented extension is invalid: ${name}`);
    extensions[`${name}.duckdb_extension.wasm`] = Buffer.from(instrumented).toString('base64');
  }
  await writeFile(resolve(scratch, 'extensions.mjs'), 'export default ' + JSON.stringify(extensions));
  const wasm = interruptDuckdbLoops(files['duckdb-eh.wasm']);
  if (!WebAssembly.validate(wasm)) throw new Error('Instrumented DuckDB WASM is invalid');
  await writeFile('dist/runtime/duckdb.wasm', wasm);
  const result = await build({ entryPoints: ['scripts/command.mjs'], bundle: true, platform: 'browser', format: 'iife',
    // Upstream Emscripten's dynamic linker evaluates its own generated bindings.
    logOverride: { 'direct-eval': 'silent' },
    globalName: 'DuckdbCommand', target: 'es2022', write: false, legalComments: 'inline', metafile: true,
    alias: { 'duckdb-extensions': resolve(scratch, 'extensions.mjs'), 'duckdb-bindings': resolve(scratch, 'bindings.mjs'), 'duckdb-module': resolve(scratch, 'module.mjs') },
    define: { require: '__duckdbNoHost', process: 'undefined', fetch: '__duckdbNoNetwork', XMLHttpRequest: '__duckdbNoNetwork', WebSocket: '__duckdbNoNetwork' },
    banner: { js: 'function __duckdbNoHost() { throw new Error("DuckDB host modules are disabled"); } function __duckdbNoNetwork() { throw new Error("DuckDB network access is disabled"); }' },
  });
  const commandSource = result.outputFiles[0].text + '\nvar createMedia = DuckdbCommand.createMedia;\n';
  // Two binary copies, UTF-8 source and three UTF-16 source/worker copies.
  if (2 * wasm.byteLength + Buffer.byteLength(commandSource) + 6 * commandSource.length > 192 * 1024 * 1024) {
    throw new Error('DuckDB assets exceed the command asset-memory allowance');
  }
  await writeFile('dist/runtime/duckdb.cjs', commandSource);
  await writeFile('dist/runtime/SOURCE.json', JSON.stringify({ package: '@duckdb/duckdb-wasm', version: '1.33.1-dev57.0', sha256: pins, extensions: { version: 'v1.5.4', platform: 'wasm_eh', sha256: extensionPins } }, null, 2) + '\n');
  const notices = [await readFile('licenses/DUCKDB.txt', 'utf8'),
    'https://raw.githubusercontent.com/duckdb/duckdb/08e34c447bae34eaee3723cac61f2878b6bdf787/extension/icu/third_party/icu/LICENSE\n\n' + await readFile('licenses/ICU.txt', 'utf8')];
  const seen = new Set();
  for (const input of Object.keys(result.metafile.inputs)) {
    let directory = dirname(resolve(input));
    while (directory !== dirname(directory)) {
      if (seen.has(directory)) break;
      seen.add(directory);
      let manifest;
      try { manifest = JSON.parse(await readFile(resolve(directory, 'package.json'), 'utf8')); } catch { directory = dirname(directory); continue; }
      if (manifest.name !== 'safe-bash-command-duckdb-wasm') {
        for (const name of ['LICENSE', 'LICENSE.txt', 'LICENSE.md', 'LICENSE-MIT', 'COPYING', 'NOTICE']) {
          try { notices.push(`${manifest.name}@${manifest.version}\n${await readFile(resolve(directory, name), 'utf8')}`); } catch { /* Not every package uses every license filename. */ }
        }
      }
      break;
    }
  }
  await writeFile('dist/runtime/LICENSES.txt', notices.join('\n\n'));
  await Promise.all(['dist/wasm.js', 'dist/wasm.d.ts', 'dist/wasm.js.map', 'dist/wasm.d.ts.map'].map(path => rm(path, { force: true })));
} finally { await rm(scratch, { recursive: true, force: true }); }
