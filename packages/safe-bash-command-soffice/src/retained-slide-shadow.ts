import type { PagedStorage } from "@poe-code/safe-fs/storage";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { RetainedPdf } from "./retained-pdf-storage.js";

/** Object-local mask, capped independently of slide size and authored blur radius. */
export async function renderSlideShadow(pdf: RetainedPdf, storage: PagedStorage, signal: AbortSignal, x: number, top: number, width: number, height: number, geometry: number, color: number, opacity: number, blur: number): Promise<void> {
  const extentX = width + 2 * blur, extentY = height + 2 * blur;
  const scale = Math.min(300 / 72, Math.sqrt(250000 / (extentX * extentY)), 4096 / Math.max(extentX, extentY));
  const columns = Math.max(1, Math.floor(extentX * scale)), rows = Math.max(1, Math.floor(extentY * scale));
  const count = columns * rows;
  // Two bounded object masks; retained PDF payloads use the caller's paged storage.
  let mask = new Uint8Array(count), target = new Uint8Array(count);
  const corner = Math.min(width, height) / 6;
  for (let row = 0; row < rows; row++) {
    const py = (row + 0.5) * extentY / rows - blur;
    for (let col = 0; col < columns; col++) {
      const px = (col + 0.5) * extentX / columns - blur;
      if (px < 0 || px > width || py < 0 || py > height) continue;
      const nx = Math.abs(2 * px / width - 1), ny = Math.abs(2 * py / height - 1);
      const dx = Math.max(corner - px, px - (width - corner), 0), dy = Math.max(corner - py, py - (height - corner), 0);
      const inside = geometry === 1 ? nx * nx + ny * ny <= 1 : geometry === 2 ? nx <= py / height : geometry === 3 ? dx * dx + dy * dy <= corner * corner : geometry === 4 ? nx + ny <= 1 : true;
      if (inside) mask[row * columns + col] = 255;
    }
    await yieldTurn(signal);
  }
  // Three separable box passes approximate a Gaussian with constant work per pixel.
  // Transparent padding is included in each window, never clamped to the object edge.
  for (let pass = 0; pass < 3; pass++) for (const vertical of [false, true]) {
    const length = vertical ? rows : columns, lines = vertical ? columns : rows;
    const radius = Math.max(1, Math.round(blur * (vertical ? rows / extentY : columns / extentX) / 2.5));
    const stride = vertical ? columns : 1;
    for (let line = 0; line < lines; line++) {
      const start = vertical ? line : line * columns;
      let sum = 0;
      for (let i = 0; i <= Math.min(radius, length - 1); i++) sum += mask[start + i * stride]!;
      for (let i = 0; i < length; i++) {
        target[start + i * stride] = Math.round(sum / (2 * radius + 1));
        if (i - radius >= 0) sum -= mask[start + (i - radius) * stride]!;
        if (i + radius + 1 < length) sum += mask[start + (i + radius + 1) * stride]!;
      }
      if (line % 32 === 0) await yieldTurn(signal);
    }
    [mask, target] = [target, mask];
  }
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
  await pdf.image({width:columns,height:rows,components:3,jpeg:false,position,size,alpha}, {x:x-blur,y:top-height-blur,width:extentX,height:extentY});
}
