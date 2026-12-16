import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { visualizationOptions } from "./visualization-options.js";
import { yieldTurn } from "safe-bash-contracts/yield";
// CGA ROM glyph subset from FFmpeg libavutil/xga_font_data.c (LGPL-2.1-or-later).
import glyphs from "./pixscope-font.json" with { type: "json" };

export async function pixscopeFrame(
  frame: MediaVideoFrame, budget: MediaBudgetTracker, signal?: AbortSignal, arguments_ = ""
): Promise<MediaVideoFrame> {
  const { x, y, w, h, o, wx, wy } = visualizationOptions("pixscope", arguments_) as { x: number; y: number; w: number; h: number; o: number; wx: number; wy: number };
  const { width, height } = frame;
  if (width < 640 || height < 480) throw new Error("pixscope: min supported resolution is 640x480");
  budget.allocateMemory(frame.data.byteLength);
  const data = new Uint8Array(frame.data);
  const sx = Math.min(width - w, Math.trunc(Math.fround((width - 1) * x)));
  const sy = Math.min(height - h, Math.trunc(Math.fround((height - 1) * y)));
  let ox = Math.trunc(Math.fround((width - 300) * Math.abs(wx)));
  let oy = Math.trunc(Math.fround((height - 480) * Math.abs(wy)));
  const overlaps = () => sx + w >= ox && sx + w <= ox + 300 && sy + h >= oy && sy + h <= oy + 480;
  if (wx < 0 && overlaps()) ox = Math.trunc(Math.fround((width - 300) * Math.fround(1 + wx)));
  if (wy < 0 && overlaps()) oy = Math.trunc(Math.fround((height - 480) * Math.fround(1 + wy)));
  const opacity = Math.trunc(Math.fround(o * 255));
  const cellWidth = Math.trunc(300 / w), cellHeight = Math.trunc(300 / h);
  for (let y = oy; y < oy + 480; y++) {
    await yieldTurn(signal);
    signal?.throwIfAborted();
    budget.checkCpu();
    for (let x = ox; x < ox + 300; x++) for (let c = 0; c < 3; c++) {
      const offset = (y * width + x) * 4 + c;
      data[offset] = Math.floor(data[offset]! * (0x1010101 - (0x10203 * opacity + 2)) / 0x1000000);
    }
  }
  const rectangle = (x: number, y: number, w: number, h: number, color: ArrayLike<number>) => {
    for (let row = Math.max(0, y); row < Math.min(height, y + h); row++) for (let col = Math.max(0, x); col < Math.min(width, x + w); col++) {
      data.set(color, (row * width + col) * 4);
    }
  };
  const sums = [0, 0, 0], squares = [0, 0, 0], mins = [255, 255, 255], maxs = [0, 0, 0];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const offset = ((sy + y) * width + sx + x) * 4;
    rectangle(ox + Math.trunc((296 - w * cellWidth) / 2) + x * cellWidth, oy + 2 + y * cellHeight, cellWidth, cellHeight, frame.data.subarray(offset, offset + 3));
    for (let c = 0; c < 3; c++) {
      const v = frame.data[offset + c]!;
      sums[c]! += v; squares[c]! += v * v;
      mins[c] = Math.min(mins[c]!, v); maxs[c] = Math.max(maxs[c]!, v);
    }
  }
  const black = [0, 0, 0], white = [255, 255, 255];
  rectangle(sx - 2, sy - 2, w + 4, 1, black);
  rectangle(sx - 1, sy - 1, w + 2, 1, white);
  rectangle(sx - 1, sy - 1, 1, h + 2, white);
  rectangle(sx - 2, sy - 2, 1, h + 4, black);
  rectangle(sx - 1, sy + h + 1, w + 3, 1, white);
  rectangle(sx - 2, sy + h + 2, w + 4, 1, black);
  rectangle(sx + w + 1, sy - 1, 1, h + 2, white);
  rectangle(sx + w + 2, sy - 2, 1, h + 5, black);
  const text = (value: string, y: number, color: ArrayLike<number>) => {
    for (const [i, char] of [...value].entries()) {
      const glyph = glyphs[char as keyof typeof glyphs];
      for (let row = 0; row < 8; row++) for (let col = 0; col < 8; col++) {
        if (glyph[row]! & (128 >> col)) rectangle(ox + 28 + i * 8 + col, y + row, 1, 1, color);
      }
    }
  };
  text("CH   AVG    MIN    MAX    RMS", oy + 305, white);
  text("CH   STD", oy + 375, white);
  for (let c = 0; c < 3; c++) {
    const average = Math.fround(sums[c]! / (w * h));
    let variance = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const delta = Math.fround(frame.data[((sy + y) * width + sx + x) * 4 + c]! - average);
      variance += Math.fround(delta * delta);
    }
    const color = [0, 0, 0]; color[c] = 255;
    text(`${"RGB"[c]}  ${average.toFixed(1).padStart(7, "0")} ${String(mins[c]).padStart(5, "0")} ${String(maxs[c]).padStart(5, "0")} ${Math.sqrt(squares[c]! / (w * h)).toFixed(1).padStart(7, "0")}`, oy + 315 + c * 15, color);
    text(`${"RGB"[c]}  ${Math.sqrt(variance / (w * h)).toFixed(2).padStart(7, "0")}`, oy + 390 + c * 15, color);
  }
  const { native: ignoredNative, ...rest } = frame;
  return { ...rest, data };
}
