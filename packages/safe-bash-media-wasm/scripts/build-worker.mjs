import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
const result = await build({ entryPoints: ['src/worker.ts'], bundle: true, platform: 'browser',
  format: 'iife', globalName: 'MediaWorker', target: 'es2022', write: false });
await mkdir('dist', { recursive: true });
await writeFile('dist/worker-source.js', `export const workerSource = ${JSON.stringify(result.outputFiles[0].text)};\n`);
await writeFile('dist/worker-source.d.ts', 'export declare const workerSource: string;\n');
// Ship only the portable decoder; the Brotli encoder is a build-time dependency.
await build({ entryPoints: ['src/brotli.ts'], bundle: true, platform: 'browser', format: 'esm',
  target: 'es2022', minifyWhitespace: true, outfile: 'dist/brotli.js' });
await writeFile('dist/brotli.d.ts', 'export declare function decompress(bytes: Uint8Array): Uint8Array<ArrayBuffer>;\n');
