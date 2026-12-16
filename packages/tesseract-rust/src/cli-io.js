import { dirname, join } from 'node:path';
import { modelSublanguages } from './index.js';
import { open } from 'node:fs/promises';
import { addAbortSignal } from 'node:stream';

export async function read(path, maxBytes, signal) {
  signal?.throwIfAborted();
  const chunks = [];
  let size = 0;
  const file = path === 'stdin' || path === '-' ? undefined : await open(path, 'r');
  try {
    const input = file ? file.createReadStream({ autoClose: false, signal }) : addAbortSignal(signal, process.stdin);
    for await (const chunk of input) {
      size += chunk.length;
      if (size > maxBytes) throw new Error('OCR input byte limit exceeded');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
  } finally { await file?.close(); }
}

export async function readModels(request, signal) {
  if (!request.modelPath) return {};
  const model = await read(request.modelPath, 64 << 20, signal);
  const sublanguages = Object.create(null);
  let remaining = (64 << 20) - model.length;
  const [primary, ...pending] = request.language.split('+');
  pending.push(...modelSublanguages(model));
  for (const language of pending) {
    if (language === primary || Object.hasOwn(sublanguages, language)) continue;
    const data = await read(join(dirname(request.modelPath), `${language}.traineddata`), remaining, signal);
    remaining -= data.length;
    sublanguages[language] = data;
    pending.push(...modelSublanguages(data));
  }
  return { model, sublanguages };
}
