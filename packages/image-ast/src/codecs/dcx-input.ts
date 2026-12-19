import type { ImageMetadata, RgbaImage, SharpInputOptions } from "../ast.js";
import type { ImageByteSource, ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { readPcxHeader, decodePcxImage, decodePcxToStorage } from "./pcx-input.js";

export function isDcxBytes(bytes: Uint8Array): boolean {
  return bytes[0] === 0xb1 && bytes[1] === 0x68 && bytes[2] === 0xde && bytes[3] === 0x3a;
}

function* dcxEntrySteps(size: number, page = 0): Generator<{ position: number; length: number }, { metadata: ImageMetadata; position: number; length: number }, Uint8Array> {
  if (size < 4100) throw new Error("Truncated DCX directory");
  if (!isDcxBytes(yield { position: 0, length: 4 })) throw new Error("Invalid DCX header");
  const directory = yield { position: 4, length: 4096 };
  const view = new DataView(directory.buffer, directory.byteOffset, directory.byteLength), offsets: number[] = [];
  for (let index = 0; index < 1024; index++) {
    const offset = view.getUint32(index * 4, true);
    if (!offset) break;
    if (offset < 4100 || offset > size - 128 || (offsets.length && offset < offsets[offsets.length - 1]! + 128)) throw new Error("Invalid DCX page offset");
    offsets.push(offset);
  }
  if (!offsets.length || offsets.length === 1024) throw new Error("Invalid DCX page directory");
  if (!Number.isInteger(page) || page < 0 || page >= offsets.length) throw new Error("DCX page out of range");
  const position = offsets[page]!, length = (offsets[page + 1] ?? size) - position;
  const { metadata } = readPcxHeader(yield { position, length: 128 }, length);
  return { position, length, metadata: { ...metadata, format: "dcx", pages: offsets.length, size } };
}

export function readDcxEntry(bytes: Uint8Array, options?: SharpInputOptions) {
  const steps = dcxEntrySteps(bytes.length, options?.page);
  let next = steps.next();
  while (!next.done) {
    options?.signal?.throwIfAborted();
    const { position, length } = next.value;
    next = steps.next(bytes.subarray(position, position + length));
  }
  return next.value;
}

export async function readDcxEntryFromSource(source: ImageByteSource, signal: AbortSignal, options?: SharpInputOptions) {
  const steps = dcxEntrySteps(source.size, options?.page);
  let next = steps.next();
  while (!next.done) {
    signal.throwIfAborted();
    const { position, length } = next.value, bytes = await source.read(position, length, { signal });
    signal.throwIfAborted();
    if (bytes.length !== length) throw new Error("Truncated DCX source");
    next = steps.next(bytes);
  }
  return next.value;
}

export function decodeDcxImage(bytes: Uint8Array, options?: SharpInputOptions): RgbaImage {
  const { position, length, metadata } = readDcxEntry(bytes, options);
  return { ...decodePcxImage(bytes.subarray(position, position + length), options), ...metadata };
}

export async function decodeDcxToStorage(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, options?: SharpInputOptions): Promise<StoredRgbaImage> {
  const { position, length, metadata } = await readDcxEntryFromSource(source, signal, options);
  const payload: ImageByteSource = { size: length, async read(offset, count) {
    signal.throwIfAborted();
    if (offset < 0 || count < 0 || offset + count > length) throw new Error("Invalid DCX payload range");
    const bytes = await source.read(position + offset, count, { signal });
    signal.throwIfAborted();
    if (bytes.length !== count) throw new Error("Truncated DCX payload");
    return bytes;
  } };
  return { ...await decodePcxToStorage(payload, storage, signal, options), ...metadata };
}
