import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

// Tape geometry and score quantization follow FFmpeg 7.0.2 vf_ssim360.c,
// Copyright (c) 2015-2021 Facebook, Inc., LGPL-2.1-or-later; see ../LICENSE.
/** Equirectangular mono tape: stream four-row strips instead of retaining projection maps. */
export async function measureTape(
  frame: MediaVideoFrame, other: MediaVideoFrame, scores: Float64Array, chroma: boolean,
  budget: MediaBudgetTracker, signal?: AbortSignal, heatmap?: Float32Array, heatmapWidth = 32, heatmapHeight = 16
): Promise<void> {
  // FFmpeg's projection geometry uses float32, including intermediate arithmetic.
  const f = Math.fround, pi = f(Math.PI), halfPi = f(Math.PI / 2), twoPi = f(2 * pi);
  const angle = Math.max(f(twoPi / frame.width), f(pi / frame.height));
  const conversion = f(halfPi / f(angle * angle));
  const start = f(conversion * f(Math.sin(f(-halfPi + f(4 * angle)))));
  const end = f(conversion * f(Math.sin(f(halfPi - f(3 * angle)))));
  const range = f(end - start);
  const length = Math.trunc(f(f(range + 2) / 4)) * 4;
  if (length < 8) throw new Error("ssim360: inputs are too small for tape measurement");
  const blocks = length / 4;
  const size = frame.width * frame.height;
  const pixels = frame.native!.pixels, target = other.native!.pixels;
  // One reusable quantized histogram and two strips of sum/main/ref/squares/products.
  const scratchBytes = 131072 * (heatmap ? 8 : 4) + 8 * 8;
  try {
    budget.allocateMemory(scratchBytes);
    const histogram = heatmap ? new Float64Array(131072) : new Uint32Array(131072);
    let previous = new Float64Array(4), current = new Float64Array(4);
    scores.fill(0);
    for (let plane = 0; plane < (chroma ? 3 : 1); plane++) {
      histogram.fill(0);
      let total = 0, totalWeight = 0;
      for (let block = 0; block < blocks; block++) {
        if (block % 32 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        let a = 0, b = 0, squares = 0, products = 0;
        for (let row = block * 4; row < block * 4 + 4; row++) {
          const x = f(start + f(range * f(row / f(length - 1))));
          const mid = tapeAsin(f(x / conversion));
          let theta = f(f(mid * halfPi) / angle);
          theta = f(theta - f(twoPi * (Math.trunc(f(theta / twoPi)) - Number(theta < 0))));
          theta = f(theta - f(twoPi * Math.trunc(f(theta / pi))));
          theta = Math.min(pi, Math.max(-pi, theta));
          const imageX = Math.min(frame.width - 1, Math.max(0, f(f(0.5 + f(theta / twoPi)) * (frame.width - 1))));
          const left = Math.trunc(imageX), dx = f(imageX - left), ix = f(1 - dx);
          const right = left + Number(dx > 1e-6);
          for (let column = 0; column < 8; column++) {
            const phi = f(mid + f(angle * f(3 - column)));
            const imageY = Math.min(frame.height - 1, Math.max(0, f(f(0.5 - f(phi / pi)) * (frame.height - 1))));
            const top = Math.trunc(imageY), dy = f(imageY - top), iy = f(1 - dy);
            const bottom = top + Number(dy > 1e-6);
            const tl = plane * size + top * frame.width + left;
            const tr = plane * size + top * frame.width + right;
            const bl = plane * size + bottom * frame.width + left;
            const br = plane * size + bottom * frame.width + right;
            const wtl = Math.trunc(f(f(ix * iy) * 65536)), wtr = Math.trunc(f(f(dx * iy) * 65536));
            const wbl = Math.trunc(f(f(ix * dy) * 65536)), wbr = Math.trunc(f(f(dx * dy) * 65536));
            const first = (wtl * pixels[tl]! + wtr * pixels[tr]! + wbl * pixels[bl]! + wbr * pixels[br]! + 32768) >> 16;
            const second = (wtl * target[tl]! + wtr * target[tr]! + wbl * target[bl]! + wbr * target[br]! + 32768) >> 16;
            a += first; b += second;
            squares += first * first + second * second;
            products += first * second;
          }
        }
        current[0] = a; current[1] = b; current[2] = squares; current[3] = products;
        if (block > 0) {
          const s1 = a + previous[0]!, s2 = b + previous[1]!;
          const ss = squares + previous[2]!, s12 = products + previous[3]!;
          const score = (2 * s1 * s2 + 416) * (2 * (s12 * 64 - s1 * s2) + 235963) /
            ((s1 * s1 + s2 * s2 + 416) * (ss * 64 - s1 * s1 - s2 * s2 + 235963));
          let weight = 1;
          if (heatmap) {
            const position = f(f(f(block - 0.5) / f(blocks - 1)) - 0.5);
            const pitch = tapeAsin(f(position * 2));
            let yaw = f(f(halfPi * pitch) / angle);
            yaw = f(yaw - f(twoPi * (Math.trunc(f(yaw / twoPi)) - Number(yaw < 0))));
            yaw = Math.min(pi, Math.max(-pi, f(yaw - f(twoPi * Math.trunc(f(yaw / pi))))));
            const normPitch = f(1 - f(f(pitch / pi) + 0.5));
            const normYaw = f(f(f(yaw / 2) / pi) + 0.5);
            const column = Math.trunc(Math.min(heatmapWidth - 1, Math.max(0, f(heatmapWidth * normYaw))));
            const row = Math.trunc(Math.min(heatmapHeight - 1, Math.max(0, f(heatmapHeight * normPitch))));
            weight = heatmap[row * heatmapWidth + column]!;
          }
          total += score * weight;
          totalWeight += weight;
          const bin = Math.max(0, Math.min(131071, Math.trunc(score * 131071.5)));
          histogram[bin] = histogram[bin]! + weight;
        }
        const swap = previous; previous = current; current = swap;
      }
      scores[plane] = total / totalWeight;
      let weight = 0, bin = histogram.length - 1;
      const targetWeight = Math.max(1, totalWeight * 0.5);
      for (; bin >= 0 && weight < targetWeight; bin--) {
        if (bin % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        weight += histogram[bin]!;
      }
      scores[3] = scores[3]! + (bin + 1) / 131071 / (chroma ? 3 : 1);
    }
  } finally { budget.releaseMemory(scratchBytes); }
}

// Float asin from glibc 2.38 e_asinf.c (Sun fdlibm / Moshier expansion).
// Copyright (C) 1993 Sun Microsystems, Inc. All rights reserved.
// Developed at SunPro, a Sun Microsystems, Inc. business.
// Permission to use, copy, modify, and distribute this software is freely
// granted, provided that this notice is preserved.
// Single-precision expansion Copyright (C) 2001 Stephen L. Moshier.
// LGPL-2.1-or-later; see ../LICENSE.
// https://github.com/bminor/glibc/blob/glibc-2.38/sysdeps/ieee754/flt-32/e_asinf.c
// Rounding Math.asin to float32 changes the selected bilinear samples.
function tapeAsin(value: number): number {
  const f = Math.fround, magnitude = Math.abs(value);
  const halfPi = f(Math.PI / 2), quarterPi = f(Math.PI / 4), lowPi = f(-4.371139000186243e-8);
  if (magnitude === 1) return Math.sign(value) * f(halfPi + lowPi);
  if (magnitude < 2 ** -27) return value;
  const t = magnitude < 0.5 ? f(value * value) : f(f(1 - magnitude) * 0.5);
  let polynomial = f(f(0.02417951451) + f(t * f(0.04216630880)));
  polynomial = f(f(0.04547037598) + f(t * polynomial));
  polynomial = f(f(0.07495297643) + f(t * polynomial));
  polynomial = f(t * f(f(0.1666675248) + f(t * polynomial)));
  if (magnitude < 0.5) return f(value + f(value * polynomial));
  const root = f(Math.sqrt(t));
  if (magnitude >= f(0.975)) {
    return Math.sign(value) * f(halfPi - f(f(2 * f(root + f(root * polynomial))) - lowPi));
  }
  // Clear the low 12 mantissa bits without allocating a bit-cast buffer.
  const step = 2 ** (Math.floor(Math.log2(root)) - 11);
  const high = Math.trunc(root / step) * step;
  const correction = f(f(t - f(high * high)) / f(root + high));
  const p = f(f(f(2 * root) * polynomial) - f(lowPi - f(2 * correction)));
  const q = f(quarterPi - f(2 * high));
  return Math.sign(value) * f(quarterPi - f(p - q));
}
