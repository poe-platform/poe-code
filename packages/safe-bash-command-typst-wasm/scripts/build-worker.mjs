import { build } from 'esbuild';
import { mkdir, writeFile, rm } from 'node:fs/promises';
const result = await build({ entryPoints: ['src/worker.ts'], bundle: true, platform: 'browser',
  // The adapter supplies an instantiated module; wasm-bindgen's URL loader is unused.
  define: { 'import.meta.url': '"typst:embedded"' },
  alias: { 'typst-compiler-runtime': './dist/runtime/compiler.mjs',
    'typst-renderer-runtime': './dist/runtime/renderer.mjs', 'typst-raster-runtime': './dist/runtime/raster.mjs' },
  format: 'iife', globalName: 'TypstWorker', target: 'es2022', write: false });
await mkdir('dist', { recursive: true });
await writeFile('dist/worker-source.js', `export const workerSource = ${JSON.stringify(result.outputFiles[0].text)};\n`);
await writeFile('dist/worker-source.d.ts', 'export declare const workerSource: string;\n');
await Promise.all(['dist/worker.js', 'dist/worker.d.ts'].map(path => rm(path, { force: true })));
