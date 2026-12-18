import { Worker } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';

export async function loadMediaAssets(directory: URL, name: string): Promise<{ source: string; readonly module: Promise<WebAssembly.Module> }> {
  const [source, bytes] = await Promise.all([readFile(new URL(name + '.cjs', directory), 'utf8'), readFile(new URL(name + '.wasm', directory))]);
  let compiled: Promise<WebAssembly.Module> | undefined;
  return { source, get module() { return compiled ??= WebAssembly.compile(bytes); } };
}

export function createMediaWorker(source: string, start: unknown, message: (value: any) => void, error: (reason: unknown) => void): () => Promise<void> {
  const worker = new Worker(source + '\nconst {parentPort,workerData}=require("node:worker_threads"); MediaWorker.run(workerData,parentPort);',
    { eval: true, execArgv: [], workerData: start });
  worker.on('message', message);
  worker.on('error', error);
  worker.on('exit', code => error(new Error(`Media worker exited unexpectedly (${code})`)));
  return async () => { await worker.terminate(); };
}
