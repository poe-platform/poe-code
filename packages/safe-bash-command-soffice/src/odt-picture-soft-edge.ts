import {resizeImage, type RgbaImage, type StoredRgbaImage} from "@poe-code/image-ast";
import type {PagedStorage} from "@poe-code/safe-fs/storage";
import {yieldTurn} from "safe-bash-contracts/yield";
import {odtLength} from "./odt-length.js";
import {resamplePdfImage} from "./retained-image-resample.js";

export function odtSoftEdgeRadius(value: string | undefined): number | undefined {
  if (value === undefined) return;
  const points = odtLength(value);
  if (points < 0) throw new Error("Invalid ODT picture soft-edge radius");
  return points * 25.4 / 72;
}

/** Writer rasterizes Draw effects at 720 DPI, capped to 250,000 pixels.
 * Radius lengths pass through the drawing model's integer twips first. */
export function softEdgeGeometry(width: number, height: number, radius: number) {
  const scale = Math.min(10, Math.sqrt(250000 / (width * height)), 4096 / Math.max(width, height));
  const columns = Math.max(1, Math.round(width * scale)), rows = Math.max(1, Math.round(height * scale));
  return {width: columns, height: rows, radius: Math.floor(Math.ceil(Math.round(radius * 1440 / 25.4) / 2) * (columns / (width * 10) + rows / (height * 10)) / 2)};
}

/** Erode the occupied alpha silhouette, then blur it; RGB never enters the filter. */
export function softenPictureMask(mask: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  if (radius * 2 >= Math.min(width, height)) return new Uint8Array(mask.length);
  let target: Uint8Array = new Uint8Array(mask.length);
  for (const vertical of [false, true]) {
    const length = vertical ? height : width, lines = vertical ? width : height, stride = vertical ? width : 1;
    for (let line = 0; line < lines; line++) {
      const start = vertical ? line : line * width;
      const empty = (i: number) => i < 0 || i >= length || mask[start + i * stride] === 0 ? 1 : 0;
      let zeros = 0;
      for (let i = -radius; i <= radius; i++) zeros += empty(i);
      for (let i = 0; i < length; i++) {
        target[start + i * stride] = zeros ? 0 : 255;
        zeros += empty(i + radius + 1) - empty(i - radius);
      }
    }
    [mask, target] = [target, mask];
  }
  // Stack blur uses a triangular kernel and fixed-point transparency arithmetic.
  // Sliding sums make its cost independent of the radius.
  radius = Math.max(2, radius);
  const divisor = (radius + 1) ** 2, shift = Math.floor(Math.log2(divisor)) + 9;
  const multiplier = Math.ceil(2 ** shift / divisor);
  for (const vertical of [false, true]) {
    const length = vertical ? height : width, lines = vertical ? width : height, stride = vertical ? width : 1;
    for (let line = 0; line < lines; line++) {
      const start = vertical ? line : line * width;
      const transparency = (i: number) => 255 - mask[start + Math.max(0, Math.min(length - 1, i)) * stride]!;
      let sum = 0, left = 0, right = 0;
      for (let i = -radius; i <= radius; i++) {
        const value = transparency(i);
        sum += value * (radius + 1 - Math.abs(i));
        if (i <= 0) left += value; else right += value;
      }
      for (let i = 0; i < length; i++) {
        target[start + i * stride] = Math.max(0, 255 - Math.floor(sum * multiplier / 2 ** shift));
        const entering = transparency(i + radius + 1);
        sum += right + entering - left;
        left += transparency(i + 1) - transparency(i - radius);
        right += entering - transparency(i + 1);
      }
    }
    [mask, target] = [target, mask];
  }
  return mask;
}

function interpolateAlpha(samples: Uint8Array, dx: number, dy: number): number {
  const top = Math.round((samples[0]! * (255 - dx) + samples[1]! * dx) / 255);
  const bottom = Math.round((samples[2]! * (255 - dx) + samples[3]! * dx) / 255);
  return Math.round((top * (255 - dy) + bottom * dy) / 255);
}

export async function retainSoftEdgePicture(image: StoredRgbaImage, storage: PagedStorage, placement: {width: number; height: number}, radius: number, signal: AbortSignal): Promise<StoredRgbaImage> {
  const size = softEdgeGeometry(placement.width, placement.height, radius), count = size.width * size.height;
  const position = storage.allocate(count * 4), mask = new Uint8Array(count), pages = new Map<number, Uint8Array>(), samples = new Uint8Array(4);
  for (let first = 0; first < count; first += 4096) {
    signal.throwIfAborted();
    const pixels = Math.min(4096, count - first), output = new Uint8Array(pixels * 4);
    for (let i = 0; i < pixels; i++) {
      const at = first + i, x = Math.floor(at % size.width * image.width / size.width), y = Math.floor(Math.floor(at / size.width) * image.height / size.height);
      const offset = (y * image.width + x) * 4, page = Math.floor(offset / 4096);
      let bytes = pages.get(page);
      if (!bytes) {
        bytes = await storage.read(image.position + page * 4096, Math.min(4096, image.width * image.height * 4 - page * 4096));
        if (pages.size === 32) pages.delete(pages.keys().next().value!);
        pages.set(page, bytes);
      }
      output.set(bytes.subarray(offset % 4096, offset % 4096 + 4), i * 4);
      if (image.hasAlpha) {
        // Draw samples alpha around source pixel centers before eroding the silhouette.
        const sx = (at % size.width + 0.5) * image.width / size.width, sy = (Math.floor(at / size.width) + 0.5) * image.height / size.height;
        const x = Math.floor(sx), y = Math.floor(sy);
        const dx = Math.trunc((sx - x - 0.5) * 255), dy = Math.trunc((sy - y - 0.5) * 255);
        for (let corner = 0; corner < 4; corner++) {
          const px = Math.max(0, Math.min(image.width - 1, x + (corner & 1 ? dx > 0 ? 1 : -1 : 0)));
          const py = Math.max(0, Math.min(image.height - 1, y + (corner & 2 ? dy > 0 ? 1 : -1 : 0)));
          const offset = (py * image.width + px) * 4, page = Math.floor(offset / 4096);
          let bytes = pages.get(page);
          if (!bytes) {
            bytes = await storage.read(image.position + page * 4096, Math.min(4096, image.width * image.height * 4 - page * 4096));
            if (pages.size === 32) pages.delete(pages.keys().next().value!);
            pages.set(page, bytes);
          }
          samples[corner] = bytes[offset % 4096 + 3]!;
        }
        output[i * 4 + 3] = interpolateAlpha(samples, Math.abs(dx), Math.abs(dy));
      }
      mask[at] = output[i * 4 + 3]!;
    }
    await storage.write(position + first * 4, output);
    await yieldTurn(signal);
  }
  const softened = softenPictureMask(mask, size.width, size.height, size.radius);
  for (let first = 0; first < count; first += 4096) {
    signal.throwIfAborted();
    const pixels = Math.min(4096, count - first), bytes = await storage.read(position + first * 4, pixels * 4);
    for (let i = 0; i < pixels; i++) bytes[i * 4 + 3] = Math.round(bytes[i * 4 + 3]! * softened[first + i]! / 255);
    await storage.write(position + first * 4, bytes);
    await yieldTurn(signal);
  }
  // PDF's effect bitmap is reduced to 300 DPI after filtering, preserving its extent.
  return resamplePdfImage({...image, position, width: size.width, height: size.height, hasAlpha: true}, storage,
    {width: Math.min(size.width, Math.max(1, Math.round(placement.width * 300 / 72))), height: Math.min(size.height, Math.max(1, Math.round(placement.height * 300 / 72)))}, signal);
}

export function softEdgePicture(image: RgbaImage, placement: {width: number; height: number}, radius: number): RgbaImage {
  const size = softEdgeGeometry(placement.width, placement.height, radius), count = size.width * size.height;
  const data = new Uint8Array(count * 4), mask = new Uint8Array(count), samples = new Uint8Array(4);
  for (let at = 0; at < count; at++) {
    const x = Math.floor(at % size.width * image.width / size.width), y = Math.floor(Math.floor(at / size.width) * image.height / size.height);
    data.set(image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4), at * 4);
    if (image.hasAlpha) {
      const sx = (at % size.width + 0.5) * image.width / size.width, sy = (Math.floor(at / size.width) + 0.5) * image.height / size.height;
      const x = Math.floor(sx), y = Math.floor(sy);
      const dx = Math.trunc((sx - x - 0.5) * 255), dy = Math.trunc((sy - y - 0.5) * 255);
      for (let corner = 0; corner < 4; corner++) {
        const px = Math.max(0, Math.min(image.width - 1, x + (corner & 1 ? dx > 0 ? 1 : -1 : 0)));
        const py = Math.max(0, Math.min(image.height - 1, y + (corner & 2 ? dy > 0 ? 1 : -1 : 0)));
        samples[corner] = image.data[(py * image.width + px) * 4 + 3]!;
      }
      data[at * 4 + 3] = interpolateAlpha(samples, Math.abs(dx), Math.abs(dy));
    }
    mask[at] = data[at * 4 + 3]!;
  }
  const softened = softenPictureMask(mask, size.width, size.height, size.radius);
  for (let at = 0; at < count; at++) data[at * 4 + 3] = Math.round(data[at * 4 + 3]! * softened[at]! / 255);
  return resizeImage({...image, data, width: size.width, height: size.height, hasAlpha: true}, {
    width: Math.min(size.width, Math.max(1, Math.round(placement.width * 300 / 72))),
    height: Math.min(size.height, Math.max(1, Math.round(placement.height * 300 / 72))),
    fit: "fill", position: "centre", kernel: "lanczos3", background: {r: 0, g: 0, b: 0, a: 0}, withoutEnlargement: true, withoutReduction: false
  });
}
