import { Worker } from 'node:worker_threads';
export { readFile as readAsset } from 'node:fs/promises';

export function createSofficeWorker(source: string, start: unknown, message: (value: any) => void, error: (reason: unknown) => void): () => Promise<void> {
  const worker = new Worker(source + '\nconst {parentPort,workerData}=require("node:worker_threads"); SofficeWorker.run(workerData,parentPort);',
    { eval: true, execArgv: [], workerData: start });
  worker.on('message', message);
  worker.on('error', error);
  worker.on('exit', code => error(new Error(`Soffice worker exited unexpectedly (${code})`)));
  return async () => { await worker.terminate(); };
}
