import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { createHasher } from "safe-bash-checksum-engine";
import { parseColorRgba } from "./ffmpeg-colors.js";
import { parseFilterExpression } from "./filter-expression.js";

export function* renderLife(
  width: number, height: number, frameCount: number, fps: number,
  options: Record<string, string>, budget: MediaBudgetTracker, pattern?: Uint8Array
): Generator<void, MediaVideoFrame[]> {
  const ratio = parseFilterExpression(options.random_fill_ratio ?? options.ratio ?? "1/PHI", "life", { PHI: (1 + Math.sqrt(5)) / 2 });
  const seed = Number(options.random_seed ?? options.seed ?? -1);
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) throw new Error("life: invalid random_fill_ratio");
  if (!Number.isInteger(seed) || seed < -1 || seed > 0xffffffff) throw new Error("life: invalid random_seed");
  const mold = Number(options.mold ?? 0);
  if (!Number.isInteger(mold) || mold < 0 || mold > 255) throw new Error("life: invalid mold");
  const lifeColor = parseColorRgba(options.life_color ?? "white");
  const deathColor = parseColorRgba(options.death_color ?? "black");
  const moldColor = parseColorRgba(options.mold_color ?? "black");
  const rule = options.rule ?? "B3/S23";
  let birthMask = 0;
  let survivalMask = 0;
  if (rule.length > 0 && "bBsS".includes(rule[0]!)) {
    for (const part of rule.split("/")) {
      const kind = part[0]?.toLowerCase();
      if (kind !== "b" && kind !== "s") throw new Error("life: invalid rule");
      let mask = 0;
      for (const digit of part.slice(1)) {
        if (digit < "0" || digit > "8") throw new Error("life: invalid rule");
        mask += 1 << Number(digit);
      }
      if (kind === "b") birthMask = (birthMask + mask) & 0xffff;
      else survivalMask = (survivalMask + mask) & 0xffff;
    }
  } else {
    const digits = rule.trimStart();
    const unsigned = digits.startsWith("+") || digits.startsWith("-") ? digits.slice(1) : digits;
    const value = Number(rule);
    if (!Number.isSafeInteger(value) || (rule !== "" && unsigned.length === 0) ||
        Array.from(unsigned).some(digit => digit < "0" || digit > "9")) throw new Error("life: invalid rule");
    // FFmpeg's numeric form stores birth in the low nine bits and survival above it.
    birthMask = value & 0x1ff;
    survivalMask = (value >> 9) & 0x1ff;
  }
  const count = width * height;
  const frames: MediaVideoFrame[] = [];
  if (frameCount === 0) return frames;
  // Validate dimensions before allocating the two evolving grids or RNG state.
  budget.recordFrame(width, height);
  let patternWidth = 0;
  let patternHeight = 0;
  let patternEnd = 0;
  if (pattern !== undefined) {
    let lineWidth = 0;
    for (let i = 0; i < pattern.length; i++) {
      if (i % 1024 === 0) { budget.checkCpu(); yield; }
      if (pattern[i] === 10) {
        patternWidth = Math.max(patternWidth, lineWidth);
        patternHeight++;
        patternEnd = i + 1;
        lineWidth = 0;
      } else lineWidth++;
    }
    if (patternWidth > width || patternHeight > height) {
      throw new Error(`life: size ${width}x${height} cannot contain pattern ${patternWidth}x${patternHeight}`);
    }
  }
  const workingBytes = count * 2 + (pattern === undefined ? 256 + 32 : 0);
  budget.allocateMemory(workingBytes);
  try {
    let grid = new Uint8Array(count);
    let next = new Uint8Array(count);
    if (pattern !== undefined) {
      const left = Math.floor((width - patternWidth) / 2);
      let row = Math.floor((height - patternHeight) / 2);
      let column = left;
      // FFmpeg consumes only newline-terminated rows and uses av_isgraph.
      for (let i = 0; i < patternEnd; i++) {
        if (i % 1024 === 0) { budget.checkCpu(); yield; }
        const byte = pattern[i]!;
        if (byte === 10) { row++; column = left; }
        else grid[row * width + column++] = byte >= 33 && byte <= 126 ? 255 : 0;
      }
    } else {
      const state = new Uint32Array(64);
      let digest = new Uint8Array(16);
      const input = new Uint8Array(16);
      const inputView = new DataView(input.buffer);
      const randomSeed = seed === -1 ? Math.floor(Math.random() * 0x100000000) : seed;
      // FFmpeg AVLFG seeds each four-word block from the preceding MD5 digest.
      for (let i = 8; i < 64; i += 4) {
        input.set(digest);
        inputView.setUint32(0, randomSeed, true);
        input[4] = i;
        digest = createHasher("md5").create().update(input).digest();
        const view = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
        for (let j = 0; j < 4; j++) state[i + j] = view.getUint32(j * 4, true);
      }
      for (let pixel = 0; pixel < count; pixel++) {
        if (pixel % 1024 === 0) { budget.checkCpu(); yield; }
        const index = pixel & 63;
        const random = (state[(index + 40) & 63]! + state[(index + 9) & 63]!) >>> 0;
        state[index] = random;
        grid[pixel] = random <= ratio * 0xffffffff ? 255 : 0;
      }
    }
    for (let frame = 0; frame < frameCount; frame++) {
      if (frame > 0) budget.recordFrame(width, height);
      budget.allocateMemory(count * 4);
      const data = new Uint8Array(count * 4);
      for (let pixel = 0; pixel < count; pixel++) {
        if (pixel % 1024 === 0) { budget.checkCpu(); yield; }
        const cell = grid[pixel]!;
        const color = cell === 255 ? lifeColor : deathColor;
        const age = Math.min(255, (255 - cell) * mold);
        for (let channel = 0; channel < 3; channel++) {
          // Match vsrc_life.c's 256-scaled death color and FAST_DIV255 rounding.
          data[pixel * 4 + channel] = mold && cell !== 255
            ? (((deathColor[channel]! * 256 + (moldColor[channel]! - deathColor[channel]!) * age + 128) * 257) >> 16)
            : color[channel]!;
        }
        data[pixel * 4 + 3] = 255;
      }
      frames.push({ width, height, data, ptsSeconds: frame / fps, durationSeconds: 1 / fps, keyframe: true });
      if (frame + 1 === frameCount) break;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const pixel = y * width + x;
          if (pixel % 1024 === 0) { budget.checkCpu(); yield; }
          let neighbors = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (dx || dy) neighbors += grid[((y + dy + height) % height) * width + (x + dx + width) % width] === 255 ? 1 : 0;
            }
          }
          next[pixel] = ((grid[pixel] === 255 ? survivalMask : birthMask) >> neighbors) & 1
            ? 255 : Math.max(0, grid[pixel]! - 1);
        }
      }
      [grid, next] = [next, grid];
    }
    return frames;
  } finally {
    budget.releaseMemory(workingBytes);
  }
}
