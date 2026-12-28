import { brotliDecompressSync } from 'node:zlib';
import { Worker } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import type { MediaWasmByteLoader } from './options.js';
import { workerSource } from './worker-source.js';

const bootstraps = new WeakMap<object, { source: string; code: string; cachedData?: Uint8Array }>();

export async function readMediaBytes(url: URL, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  signal?.throwIfAborted();
  try {
    const bytes = await readFile(url, { signal });
    signal?.throwIfAborted();
    return bytes;
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  }
}

/** Read a trusted Brotli-compressed runtime, preserving custom readers and cancellation. */
export async function readCompressedMediaBytes(url: URL, readWasm: MediaWasmByteLoader = readMediaBytes, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  signal?.throwIfAborted();
  try {
    const bytes = await readWasm(url, signal);
    signal?.throwIfAborted();
    return brotliDecompressSync(bytes);
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  }
}

export async function loadMediaAssets(directory: URL, name: string, readWasm?: MediaWasmByteLoader, signal?: AbortSignal): Promise<{ source: string; readonly module: Promise<WebAssembly.Module> }> {
  signal?.throwIfAborted();
  const binary = new URL(name + '.wasm', directory);
  const [sourceResult, bytesResult] = await Promise.allSettled([
    readFile(new URL(name + '.cjs', directory), { encoding: 'utf8', signal }),
    Promise.resolve().then(() => (readWasm ?? readMediaBytes)(binary, signal)),
  ]);
  signal?.throwIfAborted();
  if (sourceResult.status === 'rejected') throw sourceResult.reason;
  if (bytesResult.status === 'rejected') throw bytesResult.reason;
  const source = sourceResult.value, input = bytesResult.value;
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
