import type { PagedStorage } from "@poe-code/safe-fs/storage";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { RetainedPdf } from "./retained-pdf-storage.js";
import type { SlideRecords } from "./retained-slide.js";

/** Path fills and varying transparency use the same bounded sampling as slide shadows. */
export async function paintPptxGradientImage(pdf: RetainedPdf, storage: PagedStorage, signal: AbortSignal,
  stops: SlideRecords, gradient: readonly number[], x: number, top: number, width: number, height: number,
  rotation: number, flipV: boolean, geometry: number) {
  const [,first,count,angle,scaled,flipH,path,rotate,flip,l,t,r,b,fl,ft,fr,fb] = gradient;
  // Fixed-size color ramp; stop count never determines host memory use.
  const ramp = new Uint8Array(4097 * 4);
  let index = first!, left = await stops.get(index), right = await stops.get(Math.min(index + 1, first! + count! - 1));
  for (let sample = 0; sample <= 4096; sample++) {
    const position = sample / 4096;
    while (index < first! + count! - 1 && position >= right[0]!) {
      left = right; index++;
      if (index % 256 === 0) await yieldTurn(signal);
      right = index < first! + count! - 1 ? await stops.get(index + 1) : left;
    }
    const mix = right[0]! > left[0]! ? Math.max(0, Math.min(1, (position - left[0]!) / (right[0]! - left[0]!))) : 0;
    for (let channel = 0; channel < 3; channel++) {
      const shift = 16 - channel * 8, a = left[1]! >> shift & 255, b = right[1]! >> shift & 255;
      ramp[sample * 4 + channel] = Math.round(a + (b - a) * mix);
    }
    ramp[sample * 4 + 3] = Math.round(255 * (left[2]! + (right[2]! - left[2]!) * mix));
    if (sample % 256 === 0) await yieldTurn(signal);
  }
  const scale = Math.min(300 / 72, Math.sqrt(250000 / (width * height)), 4096 / Math.max(width, height));
  const columns = Math.max(1, Math.floor(width * scale)), rows = Math.max(1, Math.floor(height * scale));
  const alpha = storage.allocate(columns * rows);
  const radians = (rotate ? 0 : rotation) * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians);
  const frameWidth = Math.abs(cos) * width + Math.abs(sin) * height, frameHeight = Math.abs(sin) * width + Math.abs(cos) * height;
  const tileWidth = (1 - l! - r!) * frameWidth, tileHeight = (1 - t! - b!) * frameHeight;
  const direction = angle! * Math.PI / 180;
  const vx = Math.cos(direction) * (scaled ? tileWidth : 1), vy = Math.sin(direction) * (scaled ? tileHeight : 1);
  const length = Math.abs(tileWidth * vx) + Math.abs(tileHeight * vy);
  const tile = (value: number, reflected: boolean) => {
    const repeat = Math.floor(value), fraction = value - repeat;
    return reflected && Math.abs(repeat % 2) === 1 ? 1 - fraction : fraction;
  };
  // Polygonal path gradients shrink toward fillToRect. Circle and rectangular
  // paths use their own contours, independently of the shape's clipping path.
  const polygon = geometry === 2 ? [[0.5,0],[1,1],[0,1]] : geometry === 4 ? [[0.5,0],[1,0.5],[0.5,1],[0,0.5]]
    : geometry === 5 ? Array.from({length:10}, (_, point) => {
      const angle = point * Math.PI / 5 - Math.PI / 2, radius = point % 2 ? 0.38196601125 : 1;
      return [0.5 + Math.cos(angle) * radius / (2 * Math.cos(Math.PI / 10)), (1 + Math.sin(angle) * radius) / (1 + Math.cos(Math.PI / 5))];
    }) : undefined;
  const focalX = (fl! + 1 - fr!) / 2, focalY = (ft! + 1 - fb!) / 2;
  const pathPosition = (u: number, v: number) => {
    const dx = u < fl! ? (fl! - u) / fl! : u > 1 - fr! ? (u - 1 + fr!) / fr! : 0;
    const dy = v < ft! ? (ft! - v) / ft! : v > 1 - fb! ? (v - 1 + fb!) / fb! : 0;
    if (path === 1 || path === 3 && geometry === 1) return 1 - Math.hypot(dx, dy);
    if (path === 3 && polygon) {
      const rx = u - focalX, ry = v - focalY;
      if (!rx && !ry) return 1;
      let outer = Infinity;
      for (let edge = 0; edge < polygon.length; edge++) {
        const a = polygon[edge]!, b = polygon[(edge + 1) % polygon.length]!;
        const ex = b[0]! - a[0]!, ey = b[1]! - a[1]!, cross = rx * ey - ry * ex;
        if (!cross) continue;
        const ax = a[0]! - focalX, ay = a[1]! - focalY;
        const along = (ax * ey - ay * ex) / cross, segment = (ax * ry - ay * rx) / cross;
        if (along >= 0 && segment >= 0 && segment <= 1) outer = Math.min(outer, along);
      }
      const inner = Math.min(rx ? (1 - fl! - fr!) / (2 * Math.abs(rx)) : Infinity,
        ry ? (1 - ft! - fb!) / (2 * Math.abs(ry)) : Infinity);
      return outer > inner ? 1 - Math.max(0, 1 - inner) / (outer - inner) : 1;
    }
    return 1 - Math.max(dx, dy);
  };
  let row = 0;
  const reader = new ReadableStream<BufferSource>({async pull(controller) {
    try {
      signal.throwIfAborted();
      if (row === rows) { controller.close(); return; }
      const colors = new Uint8Array(columns * 3), mask = new Uint8Array(columns);
      for (let col = 0; col < columns; col++) {
        const px = ((col + 0.5) / columns - 0.5) * width * (flipH && rotate ? -1 : 1);
        const py = ((row + 0.5) / rows - 0.5) * height * (flipV && rotate ? -1 : 1);
        const u = tile(((cos * px - sin * py) / frameWidth + 0.5 - l!) / (1 - l! - r!), Boolean(flip! & 1));
        const v = tile(((sin * px + cos * py) / frameHeight + 0.5 - t!) / (1 - t! - b!), Boolean(flip! & 2));
        const position = path ? pathPosition(u,v) : 0.5 + ((u - 0.5) * tileWidth * vx + (v - 0.5) * tileHeight * vy) / length;
        const sample = Math.round(Math.max(0, Math.min(1, position)) * 4096) * 4;
        colors.set(ramp.subarray(sample, sample + 3), col * 3); mask[col] = ramp[sample + 3]!;
      }
      await storage.write(alpha + row * columns, mask); row++;
      await yieldTurn(signal); controller.enqueue(colors);
    } catch (error) { controller.error(error); }
  }}).pipeThrough(new CompressionStream("deflate")).getReader();
  let position = 0, size = 0;
  try {
    for (;;) {
      const item = await reader.read(); if (item.done) break;
      const at = await storage.append(item.value); if (!size) position = at;
      size += item.value.length; await yieldTurn(signal);
    }
  } finally { await reader.cancel(); reader.releaseLock(); }
  await pdf.image({width:columns,height:rows,components:3,jpeg:false,position,size,alpha}, {x,y:top-height,width,height});
}
