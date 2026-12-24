import { Worker } from 'node:worker_threads';
export { readFile as loadPandocAsset } from 'node:fs/promises';

export function createPandocWorker(source: string, start: unknown, message: (value: any) => void, error: (reason: unknown) => void): () => Promise<void> {
  const worker = new Worker(source + '\nconst {parentPort,workerData}=require("node:worker_threads"); PandocWorker.run(workerData,parentPort);',
    { eval: true, execArgv: [], workerData: start });
  worker.on('message', message);
  worker.on('error', error);
  worker.on('exit', code => error(new Error(`Pandoc worker exited unexpectedly (${code})`)));
  return async () => { await worker.terminate(); };
}
