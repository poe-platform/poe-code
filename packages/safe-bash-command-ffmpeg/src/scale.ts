import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

function scaleKernelSize(source: number, target: number, algorithm: "bicubic" | "bilinear" | "area" | "lanczos") {
  // swscale limits kernel support on small inputs rather than extending a
  // full kernel beyond both edges.
  const support = algorithm === "lanczos" ? 6 : algorithm === "bicubic" ? 4 : 2;
  return source === target ? 1 : Math.max(1, Math.min(source - 2, 1 + Math.ceil(support * Math.max(1, source / target))));
}

export function scaleWeights(source: number, target: number, algorithm: "bicubic" | "bilinear" | "area" | "lanczos", b = 0, c = 0.6) {
  const step = Math.round(source * 65536 / target);
  const size = scaleKernelSize(source, target, algorithm);
  return Array.from({ length: target }, (_, destination) => {
    const center = (destination + 0.5) * step / 65536 - 0.5;
    if (algorithm === "area" && source > target) {
      const left = destination * source / target;
      const right = (destination + 1) * source / target;
      return Array.from({ length: Math.ceil(right) - Math.floor(left) }, (_, tap) => {
        const index = Math.floor(left) + tap;
        return { index, weight: (Math.min(right, index + 1) - Math.max(left, index)) / (right - left) };
      });
    }
    const start = Math.trunc(center - (size - 2) / 2);
    const weights = Array.from({ length: size }, (_, tap) => {
      const distance = Math.abs(start + tap - center) * Math.min(1, target / source);
      // Mitchell-Netravali bicubic kernel; FFmpeg defaults to B=0, C=0.6.
      const weight = algorithm === "bilinear" || algorithm === "area" ? Math.max(0, 1 - distance)
        : algorithm === "lanczos" ? (distance === 0 ? 1 : distance < 3
          ? Math.sin(Math.PI * distance) * Math.sin(Math.PI * distance / 3) / (Math.PI * Math.PI * distance * distance / 3) : 0)
        : distance < 1
        ? (6 - 2 * b + distance * distance * ((12 - 9 * b - 6 * c) * distance - 18 + 12 * b + 6 * c)) / 6
        : distance < 2 ? (8 * b + 24 * c + distance * (-12 * b - 48 * c + distance * (6 * b + 30 * c + distance * (-b - 6 * c)))) / 6 : 0;
      return { index: Math.max(0, Math.min(source - 1, start + tap)), weight };
    });
    const sum = weights.reduce((total, tap) => total + tap.weight, 0);
    for (const tap of weights) tap.weight /= sum;
    return weights;
  });
}

export async function scaleFrame(
  data: Uint8Array, width: number, height: number,
  targetWidth: number, targetHeight: number, budget: MediaBudgetTracker, signal?: AbortSignal, algorithm: "bicubic" | "bilinear" | "area" | "lanczos" = "bicubic",
  b = 0, c = 0.6
): Promise<Uint8Array> {
  signal?.throwIfAborted();
  budget.checkCpu();
  if (width === targetWidth && height === targetHeight) return data;
  const outputBytes = targetWidth * targetHeight * 4;
  // Conservative JS storage: outer/row arrays and references, tap objects,
  // and one reusable four-channel accumulator. Area rows can span an extra tap.
  const horizontalSize = algorithm === "area" && width > targetWidth
    ? Math.ceil(width / targetWidth) + 1 : scaleKernelSize(width, targetWidth, algorithm);
  const verticalSize = algorithm === "area" && height > targetHeight
    ? Math.ceil(height / targetHeight) + 1 : scaleKernelSize(height, targetHeight, algorithm);
  const workingBytes = 192 + (targetWidth + targetHeight) * 64
    + (targetWidth * horizontalSize + targetHeight * verticalSize) * 48;
  let completed = false;
  try {
    // allocateMemory records the charge even when it rejects the reservation.
    budget.allocateMemory(outputBytes + workingBytes);
    const horizontal = scaleWeights(width, targetWidth, algorithm, b, c);
    const vertical = scaleWeights(height, targetHeight, algorithm, b, c);
    signal?.throwIfAborted();
    budget.checkCpu();
    const output = new Uint8Array(outputBytes);
    const pixel = [0, 0, 0, 0];
    let work = 0;
    for (let y = 0; y < targetHeight; y++) {
      for (let x = 0; x < targetWidth; x++) {
        pixel.fill(0);
        for (const row of vertical[y]!) {
          for (const column of horizontal[x]!) {
            if (++work % 1024 === 0) {
              await yieldTurn(signal);
              signal?.throwIfAborted();
              budget.checkCpu();
            }
            const offset = (row.index * width + column.index) * 4;
            const weight = row.weight * column.weight;
            for (let channel = 0; channel < 4; channel++) pixel[channel]! += data[offset + channel]! * weight;
          }
        }
        for (let channel = 0; channel < 4; channel++) {
          output[(y * targetWidth + x) * 4 + channel] = Math.max(0, Math.min(255, Math.round(pixel[channel]!)));
        }
      }
    }
    completed = true;
    return output;
  } finally {
    budget.releaseMemory(workingBytes + (completed ? 0 : outputBytes));
  }
}

export async function scaleNeighborGray16(
  frame: MediaVideoFrame, width: number, height: number, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame | undefined> {
  const source = frame.native;
  if (!source || source.rgba !== frame.data || source.width !== frame.width || source.height !== frame.height ||
      (source.format !== 29 && source.format !== 30)) return undefined;
  signal?.throwIfAborted();
  budget.checkCpu();
  const outputBytes = width * height * 6;
  let completed = false;
  try {
    // Retain both the original sample words and their RGBA view, with no tables
    // or intermediate frames. Charge both arrays before allocating either.
    budget.allocateMemory(outputBytes);
    const pixels = new Uint8Array(width * height * 2);
    const data = new Uint8Array(width * height * 4);
    // Match swscale's rounded 16.16 point increments, including fractional reductions.
    const xStep = Math.round(frame.width * 65536 / width);
    const yStep = Math.round(frame.height * 65536 / height);
    let work = 0;
    for (let y = 0; y < height; y++) {
      const sy = Math.min(frame.height - 1, Math.floor((y + 0.5) * yStep / 65536));
      for (let x = 0; x < width; x++) {
        if (++work % 1024 === 0) {
          await yieldTurn(signal);
          signal?.throwIfAborted();
          budget.checkCpu();
        }
        const sx = Math.min(frame.width - 1, Math.floor((x + 0.5) * xStep / 65536));
        const from = sy * frame.width + sx;
        const to = y * width + x;
        pixels[to * 2] = source.pixels[from * 2]!;
        pixels[to * 2 + 1] = source.pixels[from * 2 + 1]!;
        for (let channel = 0; channel < 4; channel++) data[to * 4 + channel] = frame.data[from * 4 + channel]!;
      }
    }
    const output = { ...frame, width, height, data, native: { ...source, width, height, pixels, rgba: data } };
    completed = true;
    return output;
  } finally {
    if (!completed) budget.releaseMemory(outputBytes);
  }
}
