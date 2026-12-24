import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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
    // Each command owns a disposable worker. Native exit must report its status
    // even when no LibreOffice conversion event loop was started (--help/version).
    const hostSocket = 'WebSocketConstructor=require("ws")';
    if (source.split(hostSocket).length !== 2) throw new Error('Unexpected Emscripten socket loader');
    const hostServer = 'var WebSocketServer=require("ws").Server;';
    if (source.split(hostServer).length !== 2) throw new Error('Unexpected Emscripten socket server');
    // This engine never has host-network authority or a Node WebSocket dependency.
    bytes = Buffer.from(source.replace(original, 'return self.startWorker(Module)')
      .replace(keepAlive, 'var noExitRuntime=false;')
      .replace(hostSocket, 'throw new Error("LibreOffice host networking is disabled")')
      .replace(hostServer, 'throw new Error("LibreOffice host networking is disabled");var WebSocketServer;'));
  }
  await writeFile(new URL(name.slice(0, -3), destination), bytes);
}
const result = await build({ entryPoints: ['src/worker.ts'], bundle: true, platform: 'browser',
  format: 'iife', globalName: 'SofficeWorker', target: 'es2022', write: false });
await writeFile('dist/worker-source.js', `export const workerSource = ${JSON.stringify(result.outputFiles[0].text)};\n`);
await writeFile('dist/worker-source.d.ts', 'export declare const workerSource: string;\n');
await Promise.all(['dist/worker.js', 'dist/worker.d.ts'].map(path => rm(path, { force: true })));
