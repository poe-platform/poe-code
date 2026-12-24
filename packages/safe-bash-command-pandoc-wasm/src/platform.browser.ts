export async function loadPandocAsset(url: URL): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Cannot load Pandoc WASM: ${response.status} ${response.url}`);
  return new Uint8Array(await response.arrayBuffer());
}

export function createPandocWorker(source: string, start: unknown, message: (value: any) => void, error: (reason: unknown) => void): () => Promise<void> {
  const url = URL.createObjectURL(new Blob([source + '\nself.onmessage = event => { self.onmessage=null; PandocWorker.run(event.data, {postMessage: value => self.postMessage(value), close: () => self.close()}); };'], { type: 'text/javascript' }));
  let worker: Worker;
  try {
    worker = new Worker(url);
    worker.onmessage = event => message(event.data);
    worker.onerror = event => error(new Error(event.message));
    worker.onmessageerror = () => error(new Error('Invalid Pandoc worker message'));
    worker.postMessage(start);
  } catch (reason) { URL.revokeObjectURL(url); throw reason; }
  return async () => { worker.terminate(); URL.revokeObjectURL(url); };
}
