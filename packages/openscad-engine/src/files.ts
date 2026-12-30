export function resolvePath(directory: string, filename: string): string {
  const combined = filename.startsWith("/") ? filename : directory + "/" + filename;
  const parts: string[] = [];
  for (const part of combined.split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && parts.length && parts.at(-1) !== "..") parts.pop();
    else if (part !== ".." || !combined.startsWith("/")) parts.push(part);
  }
  return (combined.startsWith("/") ? "/" : "") + parts.join("/");
}

export async function readFileWithSignal(readFile: (filename: string) => Promise<Uint8Array>, filename: string, signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted();
  const pending = readFile(filename);
  if (!signal) return pending;
  let abort: () => void = () => {};
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
  try { const bytes = await Promise.race([pending, cancelled]); signal.throwIfAborted(); return bytes; }
  finally { signal.removeEventListener("abort", abort); }
}
