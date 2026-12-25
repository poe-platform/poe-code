import { Worker } from 'node:worker_threads';
export { readFile as loadPandocAsset } from 'node:fs/promises';

let idle: { worker: Worker; source: string; timer: NodeJS.Timeout; retire: () => void } | undefined;

// Retain only the worker's loaded code, never an invocation or its callbacks.
// A quiet command releases the thread too; it cannot keep the process alive.
function retainWorker(worker: Worker, source: string): void {
  const retire = () => {
    if (idle?.worker !== worker) return;
    clearTimeout(idle.timer);
    idle = undefined;
    void worker.terminate();
  };
  const timer = setTimeout(retire, 1000);
  timer.unref();
  idle = { worker, source, timer, retire };
  worker.once('error', retire);
  worker.once('exit', retire);
  worker.unref();
}

export function createPandocWorker(source: string, start: unknown, message: (value: any) => void, error: (reason: unknown) => void): () => Promise<void> {
  const cached = idle?.source === source ? idle : undefined;
  const worker = cached?.worker ?? new Worker(source + '\nconst {parentPort}=require("node:worker_threads"); parentPort.on("message", start => PandocWorker.run(start, {postMessage: value => parentPort.postMessage(value), close() {}}));',
    { eval: true, execArgv: [] });
  if (cached) {
    idle = undefined;
    clearTimeout(cached.timer);
    worker.off('error', cached.retire);
    worker.off('exit', cached.retire);
  }
  worker.ref();
  let completed = false, closed = false;
  const receive = (value: any) => {
    if (value.exitCode !== undefined) completed = true;
    message(value);
  };
  const exited = (code: number) => error(new Error(`Pandoc worker exited unexpectedly (${code})`));
  worker.on('message', receive);
  worker.on('error', error);
  worker.on('exit', exited);
  try { worker.postMessage(start); }
  catch (reason) { void worker.terminate(); throw reason; }
  return async () => {
    if (closed) return;
    closed = true;
    if (!completed || idle) { await worker.terminate(); return; }
    worker.off('message', receive);
    worker.off('error', error);
    worker.off('exit', exited);
    retainWorker(worker, source);
  };
}
