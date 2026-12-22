import {decodeJpegToStorage, decodePngToStorage} from "@poe-code/image-ast";
import type {PagedStorage} from "@poe-code/safe-fs/storage";
import {yieldTurn} from "safe-bash-contracts/yield";
import type {SofficeSnapshot} from "./retained-input.js";

/** Writer scans the outer occupied pixels of each interior row, bridging holes. */
export async function odtAutoContour(resource: SofficeSnapshot, storage: PagedStorage, signal: AbortSignal): Promise<{x: number; y: number}[]> {
  signal.throwIfAborted();
  const source = {size: resource.size, read: (offset: number, length: number) => storage.read(resource.position + offset, length)};
  const signature = await source.read(0, Math.min(8, resource.size));
  const image = signature[0] === 137
    ? await decodePngToStorage(source, storage, signal, {unlimited: true})
    : await decodeJpegToStorage(source, storage, signal);
  const left: {x: number; y: number}[] = [], right: {x: number; y: number}[] = [];
  if (image.width <= 4 || image.height <= 4) return left;
  // Use the encoded alpha-channel metadata, including fully opaque RGBA.
  // RGB edge detection writes its 3x3 Sobel result at the first source row.
  let work = 0;
  const endY = image.height - (image.hasAlpha ? 1 : 2);
  for (let y = 1; y < endY; y++) {
    let first = -1, last = -1;
    for (let x = 1; x < image.width - 1; x += 4094) {
      signal.throwIfAborted();
      const count = Math.min(4094, image.width - 1 - x);
      const row = await storage.read(image.position + (y * image.width + x - 1) * 4, (count + 2) * 4);
      const middle = image.hasAlpha ? row : await storage.read(image.position + ((y + 1) * image.width + x - 1) * 4, (count + 2) * 4);
      const bottom = image.hasAlpha ? row : await storage.read(image.position + ((y + 2) * image.width + x - 1) * 4, (count + 2) * 4);
      const gray = (bytes: Uint8Array, pixel: number) => (bytes[pixel * 4]! * 77 + bytes[pixel * 4 + 1]! * 151 + bytes[pixel * 4 + 2]! * 28) >> 8;
      for (let i = 1; i <= count; i++) {
        let occupied = row[i * 4 + 3] !== 0;
        if (!image.hasAlpha) {
          const horizontal = -gray(row, i - 1) + gray(row, i + 1) - 2 * gray(middle, i - 1) + 2 * gray(middle, i + 1) - gray(bottom, i - 1) + gray(bottom, i + 1);
          const vertical = gray(row, i - 1) + 2 * gray(row, i) + gray(row, i + 1) - gray(bottom, i - 1) - 2 * gray(bottom, i) - gray(bottom, i + 1);
          occupied = horizontal * horizontal + vertical * vertical >= 128 * 128;
        }
        if (occupied) { if (first < 0) first = x + i - 1; last = x + i - 1; }
      }
      work += count;
      if (work >= 16384) { work = 0; await yieldTurn(signal); }
    }
    if (first >= 0) {
      // Writer's polygon has a 16-bit point count, including closure.
      if (left.length >= 32767) throw new Error("ODT picture contour limit exceeded");
      left.push({x: first, y}); right.push({x: last, y});
    }
  }
  return left.length ? [...left, ...right.reverse(), {...left[0]!}] : left;
}
