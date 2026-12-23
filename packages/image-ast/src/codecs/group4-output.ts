import type { RgbaImage } from "../ast.js";
import type { ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { defaultRuntime } from "@poe-code/compression";
import { createGroup4Compressor } from "./tiff-group4.js";

function* group4Chunks(image: Pick<RgbaImage, "width" | "height">): Generator<number | Uint8Array, void, Uint8Array> {
  const compressor = createGroup4Compressor(image.width);
  try {
    for (let offset = 0; offset < image.width * image.height * 4; offset += 4096) {
      const data = yield offset;
      const gray = new Uint8Array(data.length / 4);
      for (let i = 0; i < gray.length; i++) {
        // ImageMagick's standalone GROUP4 reader uses BlackIsZero polarity.
        gray[i] = 0.212656 * data[i * 4]! + 0.715158 * data[i * 4 + 1]! + 0.072186 * data[i * 4 + 2]! >= 127.5 ? 0 : 255;
      }
      yield* compressor.push(gray);
    }
    yield* compressor.push(new Uint8Array(), true);
  } finally { compressor.close(); }
}

export function encodeGroup4Image(image: RgbaImage): Uint8Array {
  const chunks: Uint8Array[] = [], steps = group4Chunks(image);
  let step = steps.next(), size = 0;
  while (!step.done) {
    if (typeof step.value === "number") step = steps.next(image.data.subarray(step.value, step.value + 4096));
    else { chunks.push(step.value); size += step.value.length; step = steps.next(); }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

export async function* encodeGroup4FromStorage(image: StoredRgbaImage, storage: ImageByteStorage, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const steps = group4Chunks(image);
  let step = steps.next();
  try {
    while (!step.done) {
      await defaultRuntime.yieldTurn(signal);
      signal.throwIfAborted();
      if (typeof step.value === "number") {
        const length = Math.min(4096, image.width * image.height * 4 - step.value);
        const data = await storage.read(image.position + step.value, length, { signal });
        signal.throwIfAborted();
        if (data.length !== length) throw new Error("Truncated GROUP4 pixel storage");
        step = steps.next(data);
      } else { yield step.value; step = steps.next(); }
    }
  } finally { steps.return(); }
}
