import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
const result = await build({ entryPoints: ['src/worker.ts'], bundle: true, platform: 'browser',
  format: 'iife', globalName: 'PandocWorker', target: 'es2022', write: false });
await mkdir('dist', { recursive: true });
await writeFile('dist/worker-source.js', `export const workerSource = ${JSON.stringify(result.outputFiles[0].text)};\n`);
await writeFile('dist/worker-source.d.ts', 'export declare const workerSource: string;\n');
