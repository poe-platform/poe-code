import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { visualizationOptions } from "./visualization-options.js";
import { yieldTurn } from "safe-bash-contracts/yield";
/*
 * oscilloscope-font.json contains a CGA ROM glyph subset from FFmpeg's
 * libavutil/xga_font_data.c, licensed under LGPL-2.1-or-later:
 *
 * FFmpeg is free software; you can redistribute it and/or modify it under
 * the terms of the GNU Lesser General Public License as published by the
 * Free Software Foundation; either version 2.1 of the License, or (at your
 * option) any later version.
 *
 * FFmpeg is distributed in the hope that it will be useful, but WITHOUT
 * ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or
 * FITNESS FOR A PARTICULAR PURPOSE. See the GNU Lesser General Public
 * License for more details: https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html
 */
import glyphs from "./oscilloscope-font.json" with { type: "json" };

export async function oscilloscope(
  frame: MediaVideoFrame, frameIndex: number, budget: MediaBudgetTracker, signal?: AbortSignal, arguments_ = ""
): Promise<MediaVideoFrame> {
  const options = visualizationOptions("oscilloscope", arguments_);
  const { width, height } = frame;
  const retained = frame.native;
  const native = retained?.format === 5 && retained.rgba === frame.data &&
    retained.width === width && retained.height === height ? retained : undefined;
  const planeSize = width * height;
  const offset = (x: number, y: number, c: number) => native
    ? c * planeSize + y * width + x : (y * width + x) * 4 + c;
  const traceWidth = Math.trunc(Math.fround(options.tw! * width));
  const traceHeight = Math.trunc(Math.fround(options.th! * height));
  const ox = Math.trunc(Math.fround((width - traceWidth) * options.tx!));
  const oy = Math.trunc(Math.fround((height - traceHeight) * options.ty!));
  const size = Math.trunc(Math.fround(Math.trunc(Math.hypot(width, height)) * options.s!));
  const cx = Math.trunc(Math.fround((width - 1) * options.x!)), cy = Math.trunc(Math.fround((height - 1) * options.y!));
  const tilt = (options.t! - 0.5) * Math.PI;
  let x0 = Math.trunc(cx - size / 2 * Math.cos(tilt)), y0 = Math.trunc(cy - size / 2 * Math.sin(tilt));
  const x1 = Math.trunc(cx + size / 2 * Math.cos(tilt)), y1 = Math.trunc(cy + size / 2 * Math.sin(tilt));
  const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let error = Math.trunc((dx > dy ? dx : -dy) / 2);
  const capacity = Math.max(dx, dy) + 1;
  budget.allocateMemory(frame.data.byteLength + (native?.pixels.byteLength ?? 0) + capacity * 3);
  const data = new Uint8Array(native ? native.pixels : frame.data);
  const samples = new Uint8Array(capacity * 3);
  const checkpoint = async () => { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); };
  let count = 0, steps = 0;
  for (;;) {
    if (steps++ % 4096 === 0) await checkpoint();
    if (x0 >= 0 && y0 >= 0 && x0 < width && y0 < height) {
      for (let c = 0; c < 3; c++) {
        const position = offset(x0, y0, c);
        samples[count * 3 + c] = data[position]!;
        // Planar input marks only luma, leaving the sampled chroma untouched.
        if (options.sc && (!native || c === 0)) data[position] = 255 * ((count + 2 + frameIndex) & 1);
      }
      count++;
    }
    if (x0 === x1 && y0 === y1) break;
    const previous = error;
    if (previous > -dx) { error -= dy; x0 += sx; }
    if (previous < dy) { error += dx; y0 += sy; }
  }
  const opacity = Math.trunc(Math.fround(options.o! * 255));
  const alpha = 0x10203 * opacity + 2;
  const black = native ? [16, 128, 128] : [0, 0, 0];
  const white = native ? [235, 128, 128] : [255, 255, 255];
  for (let y = oy; y < Math.min(height, oy + traceHeight + 20 * options.st!); y++) {
    await checkpoint();
    for (let x = ox; x < ox + traceWidth; x++) for (let c = 0; c < 3; c++) {
      const position = offset(x, y, c);
      // FFmpeg drawutils uses 24-bit fixed-point alpha, truncating the result.
      data[position] = Math.floor((data[position]! * (0x1010101 - alpha) + black[c]! * alpha) / 0x1000000);
    }
  }
  const pixel = (x: number, y: number, color: readonly number[]) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    for (let c = 0; c < 3; c++) data[offset(x, y, c)] = color[c]!;
  };
  const gray = native ? [126, 128, 128] : [128, 128, 128];
  if (options.g && height >= 10) {
    for (let x = 0; x < traceWidth; x++) {
      if (x % 4096 === 0) await checkpoint();
      if (x < traceWidth - 1) pixel(ox + x, oy, gray);
      for (let i = 1; i < 5; i++) pixel(ox + x, oy + Math.trunc(i * (traceHeight - 1) / 4), gray);
    }
    for (let y = 0; y < traceHeight; y++) {
      if (y % 4096 === 0) await checkpoint();
      for (let i = 0; i < 10; i++) pixel(ox + Math.trunc(i * (traceWidth - 1) / 10), oy + y, gray);
      pixel(ox + traceWidth - 1, oy + y, gray);
    }
  }
  // FFmpeg's limited-range BT.601 drawing colors: white, cyan and magenta.
  const colors = native ? [white, [170, 166, 16], [106, 202, 222]] : [[255, 0, 0], [0, 255, 0], [0, 0, 255]];
  let work = 0;
  for (let i = 1; i < count; i++) for (let c = 0; c < 3; c++) {
    if (!(options.c! & (1 << c))) continue;
    let x = ox + Math.trunc(i * traceWidth / count);
    let y = oy + traceHeight - Math.trunc(samples[i * 3 + c]! * traceHeight / 256);
    const px = ox + Math.trunc((i - 1) * traceWidth / count);
    const py = oy + traceHeight - Math.trunc(samples[(i - 1) * 3 + c]! * traceHeight / 256);
    const dx = Math.abs(px - x), dy = Math.abs(py - y);
    const sx = x < px ? 1 : -1, sy = y < py ? 1 : -1;
    let error = Math.trunc((dx > dy ? dx : -dy) / 2);
    for (;;) {
      if (++work % 4096 === 0) await checkpoint();
      pixel(x, y, colors[c]!);
      if (x === px && y === py) break;
      const previous = error;
      if (previous > -dx) { error -= dy; x += sx; }
      if (previous < dy) { error += dx; y += sy; }
    }
  }
  const componentCount = [0, 1, 2, 3].filter(c => options.c! & (1 << c)).length;
  if (options.st && traceHeight > 10 && traceWidth > 280 * componentCount && count) {
    let column = 0;
    for (let c = 0; c < 3; c++) {
      if (!(options.c! & (1 << c))) continue;
      let sum = 0, min = 255, max = 0;
      for (let i = 0; i < count; i++) {
        if (i % 4096 === 0) await checkpoint();
        const value = samples[i * 3 + c]!;
        sum = Math.fround(sum + value);
        min = Math.min(min, value); max = Math.max(max, value);
      }
      const average = Math.fround(sum / count);
      // printf's nearest-even rounding at the one-decimal boundary.
      const scaled = average * 10;
      const rounded = scaled % 1 === 0.5 ? 2 * Math.round(scaled / 2) : Math.round(scaled);
      const text = `${(native ? "YUV" : "RGB")[c]} avg:${(rounded / 10).toFixed(1)} min:${min} max:${max}`;
      for (const [i, char] of [...text].entries()) {
        const glyph = glyphs[char as keyof typeof glyphs];
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
          if (glyph[y]! & (128 >> x)) pixel(ox + 2 + column * 280 + i * 8 + x, oy + traceHeight + 4 + y, white);
        }
      }
      column++;
    }
  }
  if (native) {
    await checkpoint();
    const output = { ...frame, native: { ...native, pixels: data } };
    const rgba = scaleVideoPicture(output, width, height)!;
    return { ...output, data: rgba, native: { ...output.native, rgba } };
  }
  const { native: ignoredNative, ...rest } = frame;
  return { ...rest, data };
}
