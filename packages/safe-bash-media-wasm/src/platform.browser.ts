import type { MediaWasmByteLoader } from './options.js';
import { workerSource } from './worker-source.js';

export async function readMediaBytes(url: URL, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  signal?.throwIfAborted();
  try {
    const response = await fetch(url, { signal: signal ?? null });
    if (!response.ok) throw new Error(`Cannot load Wasm asset: ${response.status} ${response.url}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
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
    const { decompress } = await import('./brotli.js');
    signal?.throwIfAborted();
    // The decoder allocates an ordinary ArrayBuffer.
    return decompress(bytes) as Uint8Array<ArrayBuffer>;
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  }
}

export async function loadMediaAssets(directory: URL, name: string, readWasm?: MediaWasmByteLoader, signal?: AbortSignal): Promise<{ source: string; readonly module: Promise<WebAssembly.Module> }> {
  signal?.throwIfAborted();
  const [sourceResult, bytesResult] = await Promise.allSettled([
    (async () => {
      const response = await fetch(new URL(name + '.cjs', directory), { signal: signal ?? null });
      if (!response.ok) throw new Error(`Cannot load Wasm asset: ${response.status} ${response.url}`);
      return response.text();
    })(),
    Promise.resolve().then(() => (readWasm ?? readMediaBytes)(new URL(name + '.wasm', directory), signal)),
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
  const url = URL.createObjectURL(new Blob([runtime.source + '\nglobalThis.__mediaCreate = createMedia;\n' + workerSource + '\nself.onmessage = event => { self.onmessage=null; MediaWorker.run(event.data, {postMessage: value => self.postMessage(value), close: () => self.close()}); };'], { type: 'text/javascript' }));
  let worker: Worker;
  try {
    worker = new Worker(url);
    worker.onmessage = event => message(event.data);
    worker.onerror = event => error(new Error(event.message));
    worker.onmessageerror = () => error(new Error('Invalid media worker message'));
    worker.postMessage(start);
  } catch (reason) { URL.revokeObjectURL(url); throw reason; }
  return async () => { worker.terminate(); URL.revokeObjectURL(url); };
}
