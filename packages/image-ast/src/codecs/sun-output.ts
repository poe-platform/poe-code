import type { RgbaImage } from "../ast.js";
import type { ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { defaultRuntime } from "@poe-code/compression";
import { netpbmFormat } from "./netpbm-format.js";

/** Sun raster: packed monochrome or RT_FORMAT_RGB, with 16-bit row alignment. */
function* sunChunks(image: Pick<RgbaImage, "width" | "height">): Generator<number | Uint8Array, void, Uint8Array> {
  const { width, height } = image;
  let monochrome = true;
  for (let offset = 0; offset < width * height * 4; offset += 4096) {
    if (netpbmFormat(yield offset) !== "pbm") { monochrome = false; break; }
  }
  const rowBytes = monochrome ? Math.ceil(width / 8) : width * 3;
  const padding = rowBytes % 2;
  const header = new Uint8Array(32), view = new DataView(header.buffer);
  const fields = [0x59a66a95, width, height, monochrome ? 1 : 24, (rowBytes + padding) * height, monochrome ? 1 : 3, 0, 0];
  fields.forEach((value, index) => view.setUint32(index * 4, value));
  yield header;
  let packed = 0, bits = 0;
  for (let offset = 0; offset < width * height * 4; offset += 4096) {
    const data = yield offset;
    const first = offset / 4, count = data.length / 4;
    const rows = Math.floor((first + count) / width) - Math.floor(first / width);
    const bytes = new Uint8Array(monochrome ? Math.ceil((bits + count) / 8) + rows * (1 + padding) : count * 3 + rows * padding);
    let position = 0;
    for (let pixel = 0; pixel < count; pixel++) {
      const rowEnd = (first + pixel + 1) % width === 0;
      if (monochrome) {
        // Black is one; keep unfinished bytes across input chunks, never rows.
        if (data[pixel * 4] === 0) packed |= 0x80 >> bits;
        if (++bits === 8 || rowEnd) {
          bytes[position++] = packed;
          packed = 0; bits = 0;
        }
      } else {
        bytes[position] = data[pixel * 4]!;
        bytes[position + 1] = data[pixel * 4 + 1]!;
        bytes[position + 2] = data[pixel * 4 + 2]!;
        position += 3;
      }
      if (rowEnd) position += padding;
    }
    if (position) yield bytes.subarray(0, position);
  }
}

export function encodeSunImage(image: RgbaImage): Uint8Array {
  const chunks: Uint8Array[] = [], steps = sunChunks(image);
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

export async function* encodeSunFromStorage(image: StoredRgbaImage, storage: ImageByteStorage, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const steps = sunChunks(image);
  let step = steps.next();
  while (!step.done) {
    await defaultRuntime.yieldTurn(signal);
    signal.throwIfAborted();
    if (typeof step.value === "number") {
      const length = Math.min(4096, image.width * image.height * 4 - step.value);
      const data = await storage.read(image.position + step.value, length, { signal });
      signal.throwIfAborted();
      if (data.length !== length) throw new Error("Truncated Sun raster pixel storage");
      step = steps.next(data);
    } else { yield step.value; step = steps.next(); }
  }
}
