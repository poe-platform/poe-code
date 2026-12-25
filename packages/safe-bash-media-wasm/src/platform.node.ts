import { Worker } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import type { MediaWasmByteLoader } from './options.js';
import { workerSource } from './worker-source.js';

const bootstraps = new WeakMap<object, { source: string; code: string; cachedData?: Uint8Array }>();

export async function loadMediaAssets(directory: URL, name: string, readWasm?: MediaWasmByteLoader): Promise<{ source: string; readonly module: Promise<WebAssembly.Module> }> {
  const binary = new URL(name + '.wasm', directory);
  const [source, input] = await Promise.all([readFile(new URL(name + '.cjs', directory), 'utf8'), readWasm ? readWasm(binary) : readFile(binary)]);
  let bytes: typeof input | undefined = input;
  let compiled: Promise<WebAssembly.Module> | undefined;
  return { source, get module() { return compiled ??= WebAssembly.compile(bytes!).then(module => { bytes = undefined; return module; }); } };
}

export function createMediaWorker(runtime: { readonly source: string }, start: object, message: (value: any) => void, error: (reason: unknown) => void): () => Promise<void> {
  let bootstrap = bootstraps.get(runtime);
  if (!bootstrap || bootstrap.source !== runtime.source) {
    bootstrap = { source: runtime.source,
      code: '(function(require,module,exports,__filename,__dirname){\n' + runtime.source
        + '\nglobalThis.__mediaCreate = createMedia;\n' + workerSource
        + '\nconst {parentPort,workerData}=require("node:worker_threads"); MediaWorker.run(workerData,parentPort);\n})' };
    bootstraps.set(runtime, bootstrap);
  }
  const cached = bootstrap;
  // Share only V8 compilation data. Every call still owns a disposable worker
  // and fresh globals, Wasm memory, tool runtime and filesystem bridge.
  const worker = new Worker(`const {parentPort,workerData}=require('node:worker_threads');
    const {Script}=require('node:vm');
    const script=new Script(workerData.mediaWorkerSource,{cachedData:workerData.mediaWorkerCachedData});
    script.runInThisContext()(require,module,exports,__filename,__dirname);
    if(!workerData.mediaWorkerCachedData || script.cachedDataRejected)
      parentPort.postMessage({mediaWorkerCachedData:script.createCachedData()});`,
    { eval: true, execArgv: [], workerData: { ...start, mediaWorkerSource: cached.code, mediaWorkerCachedData: cached.cachedData } });
  worker.on('message', value => {
    if (value.mediaWorkerCachedData) cached.cachedData = value.mediaWorkerCachedData;
    else message(value);
  });
  worker.on('error', error);
  worker.on('exit', code => error(new Error(`Media worker exited unexpectedly (${code})`)));
  return async () => { await worker.terminate(); };
}
