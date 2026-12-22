import { nearLosslessPixels } from "./webp-near-lossless.js";

export interface WebpRectangle { x: number; y: number; width: number; height: number }

/** Replacement frames are cleared to transparent black after display. */
export function webpFrameBounds(width: number, exact: boolean) {
  let left = width, top = Infinity, right = -1, bottom = -1, offset = 0;
  return {
    pixels(bytes: Uint8Array) {
      for (let at = 0; at < bytes.length; at += 4, offset++) {
        if (bytes[at + 3] === 0 && (!exact || (bytes[at] === 0 && bytes[at + 1] === 0 && bytes[at + 2] === 0))) continue;
        const x = offset % width, y = Math.floor(offset / width);
        left = Math.min(left, x); top = Math.min(top, y);
        right = Math.max(right, x); bottom = Math.max(bottom, y);
      }
    },
    finish(): WebpRectangle {
      if (right < 0) return { x: 0, y: 0, width: 1, height: 1 };
      // ANMF stores offsets in units of two pixels; grow toward the origin.
      const x = left - left % 2, y = top - top % 2;
      return { x, y, width: right - x + 1, height: bottom - y + 1 };
    }
  };
}

/** Crop after preprocessing so near-lossless predictors keep their canvas context. */
export function* webpFramePixels(width: number, height: number, quality = 100, effort = 4, exact = true, bounds?: WebpRectangle): ReturnType<typeof nearLosslessPixels> {
  if (bounds?.width === width && bounds.height === height) bounds = undefined;
  if (bounds && (quality === 100 || effort === 0)) {
    for (let y = bounds.y; y < bounds.y + bounds.height; y++)
      for (let x = 0; x < bounds.width; x += 511)
        yield { data: (yield { position: (y * width + bounds.x + x) * 4, length: Math.min(511, bounds.width - x) * 4 })! };
    return;
  }
  const source = nearLosslessPixels(width, height, quality, effort, exact);
  let next = source.next(), offset = 0;
  while (!next.done) {
    if (!("data" in next.value)) { next = source.next(yield next.value); continue; }
    const bytes = next.value.data;
    if (!bounds) yield next.value;
    else {
      for (let at = 0; at < bytes.length;) {
        const x = (offset + at / 4) % width, y = Math.floor((offset + at / 4) / width);
        const end = Math.min(bytes.length, at + (width - x) * 4);
        if (y >= bounds.y && y < bounds.y + bounds.height) {
          const start = at + Math.max(0, bounds.x - x) * 4;
          const stop = Math.min(end, at + (bounds.x + bounds.width - x) * 4);
          if (start < stop) yield { data: bytes.subarray(start, stop) };
        }
        at = end;
      }
    }
    offset += bytes.length / 4;
    next = source.next();
  }
}
