import { createPythonWorker } from '#csvpy-worker';
import { pythonCodecAliases } from 'safe-bash-csv-engine/python-codec-aliases';
import type { CodecProvider } from '../contracts.js';
import { PythonException } from '../diagnostics/exception.js';
import { CsvkitBlocked } from '../errors.js';
import { decodeFrames } from './frames.js';

/** One isolated, cancellable codec state; no host files or dynamically loaded codecs. */
export async function openPythonCodec(encoding: string, operation: 'decode' | 'encode', signal: AbortSignal, errors = 'strict', stream = false) {
  signal.throwIfAborted();
  const { source } = await import('../../dist/python-worker-source.js');
  signal.throwIfAborted();
  if (typeof SharedArrayBuffer !== 'function') throw new CsvkitBlocked('Python codecs require shared memory');
  const endpoint = createPythonWorker(source);
  const shared = new SharedArrayBuffer(65544);
  const state = new Int32Array(shared, 0, 2);
  const transfer = new Uint8Array(shared, 8);
  let pending: { resolve(value: string): void; reject(error: unknown): void } | undefined;
  let request = new Uint8Array();
  let offset = 0;
  let readSize = 0;
  let output = '';
  let outputLimit = 65536;
  let closing: Promise<unknown> | undefined;
  let failed = false;
  let failure: unknown;
  const close = (): Promise<unknown> => {
    if (closing) return closing;
    signal.removeEventListener('abort', aborted);
    pending?.reject(signal.aborted ? signal.reason : new CsvkitBlocked('codec session closed'));
    pending = undefined;
    Atomics.store(state, 0, 2); Atomics.notify(state, 0);
    return closing = Promise.resolve(endpoint.terminate());
  };
  const fail = (error: unknown): void => { failed = true; failure = error; pending?.reject(error); pending = undefined; void close(); };
  const aborted = (): void => { fail(signal.reason); };
  signal.addEventListener('abort', aborted, { once: true });
  const reply = (size: number): void => {
    Atomics.store(state, 1, size); Atomics.store(state, 0, 1); Atomics.notify(state, 0);
  };
  const send = (): void => {
    if (!readSize || offset === request.length) return;
    const size = Math.min(readSize, request.length - offset);
    transfer.set(request.subarray(offset, offset + size)); offset += size;
    readSize = 0; reply(size);
  };
  endpoint.onMessage(message => {
    if (closing) return;
    try {
      signal.throwIfAborted();
      if (message.type !== 'io') throw new CsvkitBlocked(message.type === 'error' ? message.message : 'codec worker exited');
      if (message.channel === 'stdin') { readSize = message.size; send(); return; }
      if (message.channel !== 'stdout') throw new CsvkitBlocked('codec worker diagnostic');
      output += new TextDecoder().decode(transfer.subarray(0, message.size));
      if (output.length > outputLimit) throw new CsvkitBlocked('codec response budget exceeded');
      reply(0);
      if (output.endsWith('\n')) {
        const result = JSON.parse(output) as string[];
        output = '';
        const current = pending; pending = undefined;
        if (result[0] === 'ok') current?.resolve(result[1]!);
        else current?.reject(new PythonException(result[1]!, result[2]!));
      }
    } catch (error) { fail(error); }
  }, fail);
  const call = (value: readonly unknown[]): Promise<string> => {
    signal.throwIfAborted();
    if (failed) throw failure;
    if (closing || pending) throw new CsvkitBlocked('codec session unavailable');
    request = new TextEncoder().encode(JSON.stringify(value) + '\n'); offset = 0;
    outputLimit = request.length * 12 + 65536;
    return new Promise((resolve, reject) => { pending = { resolve, reject }; send(); });
  };
  try {
    endpoint.postMessage({ shared, payload: '{}', banner: '', codec: true, workLimit: 100_000_000 });
    await call(['init', encoding, operation, errors, stream]);
  }
  catch (error) { await close(); throw error; }
  return { call, close };
}

function hex(bytes: Uint8Array): string {
  let result = '';
  for (const byte of bytes) result += byte.toString(16).padStart(2, '0');
  return result;
}

export function codecBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index++) bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

export const registryCodec: CodecProvider = {
  names: Object.freeze([...new Set(Object.values(pythonCodecAliases))]),
  async *decodeStream(source, encoding, signal, retain) {
    const session = await openPythonCodec(encoding, 'decode', signal);
    try {
      for await (const frame of decodeFrames(source, signal, retain)) yield await session.call(['data', hex(frame), false, false]);
      yield await session.call(['data', '', true, false]);
    } finally { await session.close(); }
  },
  async decode(bytes, encoding, signal) {
    const session = await openPythonCodec(encoding, 'decode', signal);
    try { return await session.call(['data', hex(bytes), true, true]); }
    finally { await session.close(); }
  },
  async encode(text, encoding, signal) {
    const session = await openPythonCodec(encoding, 'encode', signal);
    try { return codecBytes(await session.call(['data', text, true, true])); }
    finally { await session.close(); }
  }
};
