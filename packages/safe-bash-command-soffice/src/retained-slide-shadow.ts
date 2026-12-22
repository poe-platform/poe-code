import type { PagedStorage } from "@poe-code/safe-fs/storage";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { RetainedPdf } from "./retained-pdf-storage.js";

/** Two object-local masks, capped independently of page size and blur radius. */
export function* shadowMask(width: number, height: number, geometry: number, blur: number, grow = 0): Generator<void, {mask: Uint8Array; columns: number; rows: number; extentX: number; extentY: number}> {
  const margin = blur + grow;
  const extentX = width + 2 * margin, extentY = height + 2 * margin;
  const scale = Math.min((grow ? 600 : 300) / 72, Math.sqrt(250000 / (extentX * extentY)), 4096 / Math.max(extentX, extentY));
  const columns = Math.max(1, Math.floor(extentX * scale)), rows = Math.max(1, Math.floor(extentY * scale));
  const count = columns * rows;
  // Glow expands a binary silhouette at printer resolution before the blur.
  const dilation = Math.floor(Math.ceil(margin * scale) / 2);
  const insetX = Math.ceil(margin * columns / extentX) - dilation;
  const insetY = Math.ceil(margin * rows / extentY) - dilation;
  // Two bounded object masks; retained PDF payloads use the caller's paged storage.
  let mask = new Uint8Array(count), target = new Uint8Array(count);
  const corner = Math.min(width, height) / 6;
  for (let row = 0; row < rows; row++) {
    const py = (row + 0.5) * extentY / rows - blur;
    for (let col = 0; col < columns; col++) {
      const px = (col + 0.5) * extentX / columns - blur;
      if (grow) {
        if (col >= insetX && col < columns - insetX && row >= insetY && row < rows - insetY) mask[row * columns + col] = 255;
        continue;
      }
      if (geometry !== 0 && (px < 0 || px > width || py < 0 || py > height)) continue;
      const nx = Math.abs(2 * px / width - 1), ny = Math.abs(2 * py / height - 1);
      const dx = Math.max(corner - px, px - (width - corner), 0), dy = Math.max(corner - py, py - (height - corner), 0);
      const inside = geometry === 1 ? nx * nx + ny * ny <= 1 : geometry === 2 ? nx <= py / height : geometry === 3 ? dx * dx + dy * dy <= corner * corner : geometry === 4 ? nx + ny <= 1 : true;
      if (inside) mask[row * columns + col] = 255;
      if (geometry === 0) {
        const left = col * extentX / columns - blur, upper = row * extentY / rows - blur;
        const coverageX = Math.max(0, Math.min(left + extentX / columns, width) - Math.max(left, 0)) * columns / extentX;
        const coverageY = Math.max(0, Math.min(upper + extentY / rows, height) - Math.max(upper, 0)) * rows / extentY;
        mask[row * columns + col] = Math.round(255 * coverageX * coverageY);
      }
    }
    yield;
  }
  // Stack blur is a separable triangular kernel. Running left/right sums keep
  // work linear in the mask size, independent of the authored radius.
  for (const vertical of [false, true]) {
    const length = vertical ? rows : columns, lines = vertical ? columns : rows;
    const radius = Math.max(2, grow ? dilation : Math.floor(blur * (vertical ? rows / extentY : columns / extentX)));
    const divisor = (radius + 1) ** 2;
    const stride = vertical ? columns : 1;
    for (let line = 0; line < lines; line++) {
      const start = vertical ? line : line * columns;
      const pixel = (i: number) => mask[start + Math.max(0, Math.min(length - 1, i)) * stride]!;
      let sum = 0, left = 0, right = 0;
      for (let i = -radius; i <= radius; i++) {
        const value = pixel(i);
        sum += value * (radius + 1 - Math.abs(i));
        if (i <= 0) left += value; else right += value;
      }
      for (let i = 0; i < length; i++) {
        target[start + i * stride] = Math.ceil(sum / divisor);
        const entering = pixel(i + radius + 1);
        sum += right + entering - left;
        left += pixel(i + 1) - pixel(i - radius);
        right += entering - pixel(i + 1);
      }
      if (line % 32 === 0) yield;
    }
    [mask, target] = [target, mask];
  }
  return {mask, columns, rows, extentX, extentY};
}

export async function renderSlideShadow(pdf: RetainedPdf, storage: PagedStorage, signal: AbortSignal, x: number, top: number, width: number, height: number, geometry: number, color: number, opacity: number, blur: number, grow = 0): Promise<void> {
  const steps = shadowMask(width, height, geometry, blur, grow);
  let step = steps.next();
  while (!step.done) { await yieldTurn(signal); step = steps.next(); }
  const {mask, columns, rows, extentX, extentY} = step.value, count = mask.length;
  const alpha = storage.allocate(count);
  for (let first = 0; first < count; first += 4096) {
    const chunk = mask.subarray(first, Math.min(first + 4096, count));
    for (let i = 0; i < chunk.length; i++) chunk[i] = Math.round(chunk[i]! * opacity);
    await storage.write(alpha + first, chunk);
    await yieldTurn(signal);
  }
  let offset = 0;
  const reader = new ReadableStream<BufferSource>({pull(controller) {
    signal.throwIfAborted();
    if (offset === count) { controller.close(); return; }
    const pixels = Math.min(4096, count - offset), bytes = new Uint8Array(pixels * 3);
    for (let i = 0; i < pixels; i++) { bytes[i * 3] = color >> 16 & 255; bytes[i * 3 + 1] = color >> 8 & 255; bytes[i * 3 + 2] = color & 255; }
    offset += pixels; controller.enqueue(bytes);
  }}).pipeThrough(new CompressionStream("deflate")).getReader();
  let position = 0, size = 0;
  try {
    for (;;) {
      const item = await reader.read(); if (item.done) break;
      const at = await storage.append(item.value); if (!size) position = at;
      size += item.value.length; await yieldTurn(signal);
    }
  } finally { await reader.cancel(); reader.releaseLock(); }
  await pdf.image({width:columns,height:rows,components:3,jpeg:false,position,size,alpha}, {x:x-blur-grow,y:top-height-blur-grow,width:extentX,height:extentY});
}
