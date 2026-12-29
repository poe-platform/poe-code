import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { build } from 'esbuild';
const sources = JSON.parse(await readFile(new URL('./sources.json', import.meta.url), 'utf8'));
const destination = new URL('../dist/runtime/', import.meta.url);
await mkdir(destination, { recursive: true });
await writeFile(new URL('SOURCE.json', destination), JSON.stringify(sources, null, 2) + '\n');
for (const [name, sha256] of Object.entries(sources.assets)) {
  const response = await fetch(`https://github.com/eze-paz/libreoffice-wasm/releases/download/${sources.release}/${name}`);
  if (!response.ok) throw new Error(`LibreOffice asset ${name}: ${response.status}`);
  const compressed = new Uint8Array(await response.arrayBuffer());
  if (createHash('sha256').update(compressed).digest('hex') !== sha256) throw new Error(`LibreOffice checksum mismatch: ${name}`);
  let bytes = gunzipSync(compressed);
  if (name === 'soffice.js.gz') {
    const source = bytes.toString();
    // A cooperative realm is a function scope, not a Window global environment.
    const original = 'return startWorker(Module)';
    if (source.split(original).length !== 2) throw new Error('Unexpected Emscripten worker entry');
    const keepAlive = 'var noExitRuntime=true;';
    if (source.split(keepAlive).length !== 2) throw new Error('Unexpected Emscripten keepalive');
    // Emscripten passes DEFAULT_PTHREAD_STACK_SIZE into native thread init.
    // Its allocator then owns each stack for the thread's full lifetime. The
    // upstream 64 KiB stack overflows during XLSX -> SpreadsheetML export;
    // use 1 MiB stacks within the existing fixed, budgeted Wasm memory.
    const threadInit = '__emscripten_thread_init(tb,!ENVIRONMENT_IS_WORKER,1,!ENVIRONMENT_IS_WEB,65536,false)';
    if (source.split(threadInit).length !== 2) throw new Error('Unexpected Emscripten pthread stack initialization');
    // Each command owns a disposable worker. Native exit must report its status
    // even when no LibreOffice conversion event loop was started (--help/version).
    const hostSocket = 'WebSocketConstructor=require("ws")';
    if (source.split(hostSocket).length !== 2) throw new Error('Unexpected Emscripten socket loader');
    const hostServer = 'var WebSocketServer=require("ws").Server;';
    if (source.split(hostServer).length !== 2) throw new Error('Unexpected Emscripten socket server');
    // This engine never has host-network authority or a Node WebSocket dependency.
    bytes = Buffer.from(source.replace(original, 'return self.startWorker(Module)')
      .replace(keepAlive, 'var noExitRuntime=false;')
      .replace(threadInit, threadInit.replace('65536', '1048576'))
      .replace(hostSocket, 'throw new Error("LibreOffice host networking is disabled")')
      .replace(hostServer, 'throw new Error("LibreOffice host networking is disabled");var WebSocketServer;'));
  }
  await writeFile(new URL(name.slice(0, -3), destination), bytes);
}
// The upstream image omits the resources selected by the SpreadsheetML filter.
// Add only these exact LibreOffice sources; leave the compiled engine unchanged.
const data = new URL('soffice.data', destination);
const metadataFile = new URL('soffice.data.js.metadata', destination);
const metadata = JSON.parse(await readFile(metadataFile, 'utf8'));
if ((await stat(data)).size !== metadata.remote_package_size) throw new Error('Unexpected LibreOffice data image size');
const directories = new Set();
for (const [path, sha256] of Object.entries(sources.xslt)) {
  const response = await fetch(`https://raw.githubusercontent.com/LibreOffice/core/${sources.libreofficeCommit}/filter/source/xslt/${path}`);
  if (!response.ok) throw new Error(`LibreOffice stylesheet ${path}: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error(`LibreOffice checksum mismatch: ${path}`);
  const filename = '/instdir/share/xslt/' + path;
  if (metadata.files.some(file => file.filename === filename)) throw new Error(`Duplicate LibreOffice resource: ${filename}`);
  const start = metadata.remote_package_size;
  metadata.remote_package_size += bytes.length;
  metadata.files.push({ filename, start, end: metadata.remote_package_size });
  directories.add(posix.dirname(filename));
  await appendFile(data, bytes);
}
await writeFile(metadataFile, JSON.stringify(metadata));
const glueFile = new URL('soffice.js', destination);
const glue = await readFile(glueFile, 'utf8');
const dataRequest = 'function DataRequest(start,end,audio)';
if (glue.split(dataRequest).length !== 2) throw new Error('Unexpected Emscripten data loader');
const createDirectories = [...directories].map(path => `Module["FS_createPath"]("/",${JSON.stringify(path.slice(1))},true,true);`).join('');
await writeFile(glueFile, glue.replace(dataRequest, createDirectories + dataRequest));
const result = await build({ entryPoints: ['src/worker.ts'], bundle: true, platform: 'browser',
  format: 'iife', globalName: 'SofficeWorker', target: 'es2022', write: false });
await writeFile('dist/worker-source.js', `export const workerSource = ${JSON.stringify(result.outputFiles[0].text)};\n`);
await writeFile('dist/worker-source.d.ts', 'export declare const workerSource: string;\n');
await Promise.all(['dist/worker.js', 'dist/worker.d.ts'].map(path => rm(path, { force: true })));
