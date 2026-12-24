export async function loadTypstAsset(url: URL, options: { signal: AbortSignal }): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`Cannot load Typst WASM: ${response.status} ${response.url}`);
  return new Uint8Array(await response.arrayBuffer());
}

export function createTypstWorker(source: string, start: unknown, message: (value: any) => void, error: (reason: unknown) => void): () => Promise<void> {
  const url = URL.createObjectURL(new Blob([source + '\nself.onmessage = event => { self.onmessage=null; TypstWorker.run(event.data, {postMessage: value => self.postMessage(value), close: () => self.close()}); };'], { type: 'text/javascript' }));
  let worker: Worker;
  try {
    worker = new Worker(url);
    worker.onmessage = event => message(event.data);
    worker.onerror = event => error(new Error(event.message));
    worker.onmessageerror = () => error(new Error('Invalid Typst worker message'));
    worker.postMessage(start);
  } catch (reason) { URL.revokeObjectURL(url); throw reason; }
  return async () => { worker.terminate(); URL.revokeObjectURL(url); };
}
