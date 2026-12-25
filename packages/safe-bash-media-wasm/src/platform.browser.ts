import type { MediaWasmByteLoader } from './options.js';
import { workerSource } from './worker-source.js';

export async function loadMediaAssets(directory: URL, name: string, readWasm?: MediaWasmByteLoader): Promise<{ source: string; readonly module: Promise<WebAssembly.Module> }> {
  const responses = await Promise.all((readWasm ? ['.cjs'] : ['.cjs', '.wasm']).map(suffix => fetch(new URL(name + suffix, directory))));
  for (const response of responses) if (!response.ok) throw new Error(`Cannot load Wasm asset: ${response.status} ${response.url}`);
  const [source, input] = await Promise.all([responses[0]!.text(), readWasm ? readWasm(new URL(name + '.wasm', directory)) : responses[1]!.arrayBuffer()]);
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
