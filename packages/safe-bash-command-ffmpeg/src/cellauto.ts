import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { createHasher } from "safe-bash-checksum-engine";
import { parseFilterExpression } from "./filter-expression.js";

export function* renderCellauto(
  width: number, height: number, frameCount: number, fps: number,
  options: Record<string, string>, budget: MediaBudgetTracker, pattern?: Uint8Array
): Generator<void, MediaVideoFrame[]> {
  const ratio = parseFilterExpression(options.random_fill_ratio ?? options.ratio ?? "1/PHI", "cellauto", { PHI: (1 + Math.sqrt(5)) / 2 });
  const seed = Number(options.random_seed ?? options.seed ?? -1);
  const rule = Number(options.rule ?? 110);
  const full = Number(options.start_full ?? options.full ?? 1);
  const stitch = Number(options.stitch ?? 1);
  const scroll = Number(options.scroll ?? 1);
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) throw new Error("cellauto: invalid random_fill_ratio");
  if (!Number.isInteger(seed) || seed < -1 || seed > 0xffffffff) throw new Error("cellauto: invalid random_seed");
  if (!Number.isInteger(rule) || rule < 0 || rule > 255) throw new Error("cellauto: invalid rule");
  if (![0, 1].includes(full) || ![0, 1].includes(stitch)) throw new Error("cellauto: invalid full or stitch");
  if (![0, 1].includes(scroll)) throw new Error("cellauto: invalid scroll");
  const inline = options.pattern ?? options.p;
  if (inline !== undefined && pattern !== undefined) throw new Error("cellauto: Only one of the filename or pattern options can be used");
  const frames: MediaVideoFrame[] = [];
  if (frameCount === 0) return frames;
  budget.recordFrame(width, height);
  const count = width * height;
  // UTF-8 uses at most three bytes per UTF-16 code unit.
  const workingBytes = count + width + 256 + 32 + (inline?.length ?? 0) * 3;
  budget.allocateMemory(workingBytes);
  try {
    if (inline !== undefined) pattern = new TextEncoder().encode(inline);
    const grid = new Uint8Array(count);
    const next = new Uint8Array(width);
    if (pattern !== undefined) {
      const newline = pattern.indexOf(10);
      const length = inline !== undefined || newline < 0 ? pattern.length : newline;
      if (length > width) throw new Error("cellauto: pattern is wider than the frame");
      const offset = Math.floor((width - length) / 2);
      for (let x = 0; x < length; x++) {
        if (x % 1024 === 0) { budget.checkCpu(); yield; }
        if (pattern[x] === 10 || pattern[x] === 0) break;
        grid[offset + x] = pattern[x]! > 32 && pattern[x]! < 127 ? 1 : 0;
      }
    } else {
      const state = new Uint32Array(64);
      const input = new Uint8Array(16);
      const inputView = new DataView(input.buffer);
      const randomSeed = seed === -1 ? Math.floor(Math.random() * 0x100000000) : seed;
      // FFmpeg AVLFG seeds each four-word block with the preceding MD5 digest.
      for (let i = 8; i < 64; i += 4) {
        inputView.setUint32(0, randomSeed, true);
        input[4] = i;
        input.set(createHasher("md5").create().update(input).digest());
        for (let j = 0; j < 4; j++) state[i + j] = inputView.getUint32(j * 4, true);
      }
      for (let x = 0; x < width; x++) {
        if (x % 1024 === 0) { budget.checkCpu(); yield; }
        const index = x & 63;
        const random = (state[(index + 40) & 63]! + state[(index + 9) & 63]!) >>> 0;
        state[index] = random;
        grid[x] = random <= ratio * 0xffffffff ? 1 : 0;
      }
    }
    let row = 0;
    let filled = 1;
    for (let frame = 0; frame < frameCount; frame++) {
      if (frame > 0) budget.recordFrame(width, height);
      const generations = frame === 0 ? (full ? height - 1 : 0) : 1;
      for (let generation = 0; generation < generations; generation++) {
        for (let x = 0; x < width; x++) {
          if (x % 1024 === 0) { budget.checkCpu(); yield; }
          const left = x > 0 ? grid[row * width + x - 1]! : stitch ? grid[row * width + width - 1]! : 0;
          const right = x + 1 < width ? grid[row * width + x + 1]! : stitch ? grid[row * width]! : 0;
          next[x] = (rule >> ((left << 2) | (grid[row * width + x]! << 1) | right)) & 1;
        }
        row = (row + 1) % height;
        grid.set(next, row * width);
        filled = Math.min(height, filled + 1);
      }
      budget.allocateMemory(count * 4);
      const data = new Uint8Array(count * 4);
      const first = scroll && filled === height ? (row + 1) % height : 0;
      for (let pixel = 0; pixel < count; pixel++) {
        if (pixel % 1024 === 0) { budget.checkCpu(); yield; }
        const value = grid[(first * width + pixel) % count]! * 255;
        data[pixel * 4] = data[pixel * 4 + 1] = data[pixel * 4 + 2] = value;
        data[pixel * 4 + 3] = 255;
      }
      frames.push({ width, height, data, ptsSeconds: frame / fps, durationSeconds: 1 / fps, keyframe: true });
    }
    return frames;
  } finally {
    budget.releaseMemory(workingBytes);
  }
}
