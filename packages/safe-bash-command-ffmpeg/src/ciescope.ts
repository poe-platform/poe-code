/*
 * Copyright (c) 2000 John Walker
 * Copyright (c) 2016 Paul B Mahol
 *
 * This file is part of FFmpeg.
 *
 * FFmpeg is free software; you can redistribute it and/or
 * modify it under the terms of the GNU Lesser General Public
 * License as published by the Free Software Foundation; either
 * version 2.1 of the License, or (at your option) any later version.
 *
 * FFmpeg is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
 * Lesser General Public License for more details.
 *
 * You should have received a copy of the GNU Lesser General Public
 * License along with FFmpeg; if not, write to the Free Software
 * Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA
 */

import { type MediaVideoFrame, type MediaBudgetTracker } from "@poe-code/mp4-ast";
import { visualizationOptions } from "./visualization-options.js";
import { yieldTurn } from "safe-bash-contracts/yield";
import spectral from "./ciescope-spectral.json" with { type: "json" };

// RGB primaries and white points in FFmpeg's color-system order.
const primaries = [
  [0.67, 0.33, 0.21, 0.71, 0.14, 0.08, 0.310063, 0.316158],
  [0.64, 0.33, 0.29, 0.60, 0.15, 0.06, 0.312713, 0.329016],
  [0.630, 0.340, 0.310, 0.595, 0.155, 0.070, 0.312713, 0.329016],
  [0.670, 0.330, 0.210, 0.710, 0.150, 0.060, 0.312713, 0.329016],
  [0.625, 0.340, 0.280, 0.595, 0.115, 0.070, 0.312713, 0.329016],
  [0.7347, 0.2653, 0.1152, 0.8264, 0.1566, 0.0177, 0.34570, 0.3585],
  [0.7347, 0.2653, 0.2738, 0.7174, 0.1666, 0.0089, 1/3, 1/3],
  [0.64, 0.33, 0.30, 0.60, 0.15, 0.06, 0.312713, 0.329016],
  [0.708, 0.292, 0.170, 0.797, 0.131, 0.046, 0.312713, 0.329016],
  [0.680, 0.320, 0.265, 0.690, 0.150, 0.060, 0.314, 0.351]
].map(values => values.map(Math.fround));
const f = Math.fround;
function transform(matrix: number[][], x: number, y: number, z: number): number[] {
  return matrix.map(row => f(f(f(row[0]! * x) + f(row[1]! * y)) + f(row[2]! * z)));
}

function invert(matrix: number[][]): number[][] {
  const result = Array.from({ length: 3 }, () => [0, 0, 0]);
  for (let row = 0; row < 3; row++) for (let column = 0; column < 3; column++) {
    const rows = [0, 1, 2].filter(i => i !== column), columns = [0, 1, 2].filter(i => i !== row);
    result[row]![column] = (row + column) % 2 === 0 ? 1 : -1;
    result[row]![column]! *= f(f(matrix[rows[0]!]![columns[0]!]! * matrix[rows[1]!]![columns[1]!]!) -
      f(matrix[rows[1]!]![columns[0]!]! * matrix[rows[0]!]![columns[1]!]!));
  }
  const det = f(1 / f(f(f(matrix[0]![0]! * result[0]![0]!) + f(matrix[1]![0]! * result[0]![1]!)) + f(matrix[2]![0]! * result[0]![2]!)));
  return result.map(row => row.map(value => f(value * det)));
}

export async function ciescopeFrame(
  frame: MediaVideoFrame, size: number, budget: MediaBudgetTracker, signal?: AbortSignal, arguments_ = ""
): Promise<MediaVideoFrame> {
  const options = visualizationOptions("ciescope", arguments_);
  const system = primaries[options.system!]!;
  const x = [0, 2, 4, 6].map(i => f(system[i]! / system[i + 1]!));
  const z = [0, 2, 4, 6].map(i => f(f(f(1 - system[i]!) - system[i + 1]!) / system[i + 1]!));
  const scales = transform(invert([x.slice(0, 3), [1, 1, 1], z.slice(0, 3)]), x[3]!, 1, z[3]!);
  const rgbToXyz = [scales.map((value, i) => f(value * x[i]!)), scales, scales.map((value, i) => f(value * z[i]!))];
  const xyzToRgb = invert(rgbToXyz);
  const coordinates = (x: number, y: number): [number, number] => {
    if (!options.cie) return [x, y];
    const scale = f(1 / f(f(f(-2 * x) + f(12 * y)) + 3));
    return [f(f(4 * x) * scale), f(f((options.cie === 1 ? 6 : 9) * y) * scale)];
  };
  budget.recordFrame(size, size);
  budget.allocateMemory(size * size * 16);
  const pixels = new Uint16Array(size * size * 4);
  const edge = size - 1;
  const put = (x: number, y: number, value: number) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    pixels.fill(value, (y * size + x) * 4, (y * size + x) * 4 + 4);
  };
  // FFmpeg's antialiased spectral-locus outline also determines the filled area.
  const line = (x0: number, y0: number, x1: number, y1: number) => {
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
    const scale = dx + dy === 0 ? 1 : Math.trunc(0xffffff / (dx + dy));
    dx *= scale; dy *= scale;
    let err = dx - dy;
    for (;;) {
      put(x0, y0, 65535 - (Math.abs(err - dx + dy) >> 8));
      const e2 = err, x2 = x0;
      if (2 * e2 >= -dx) {
        if (x0 === x1) break;
        if (e2 + dy < 0xff0000) put(x0, y0 + sy, 65535 - (Math.abs(e2 + dy) >> 8));
        err -= dy; x0 += sx;
      }
      if (2 * e2 <= dy) {
        if (y0 === y1) break;
        if (dx - e2 < 0xff0000) put(x2 + sx, y0, 65535 - (Math.abs(dx - e2) >> 8));
        err += dx; y0 += sy;
      }
    }
  };
  const points = spectral.map(([x, y, z]) => {
    const sum = f(f(f(x!) + f(y!)) + f(z!));
    const [cx, cy] = coordinates(f(f(x!) / sum), f(f(y!) / sum));
    return [Math.trunc(f(cx * edge)), Math.trunc(f(edge - f(cy * edge)))] as const;
  });
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!, b = points[(i + 1) % points.length]!;
    line(a[0], a[1], b[0], b[1]);
  }
  const toe = f(0.018);
  const toeScale = (1.099 * Math.pow(toe, 0.45) - 0.099) / toe;
  if (options.fill) for (let y = 0; y < size; y++) {
    if (y % 8 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
    let left = 0, right = edge;
    while (left < size && pixels[(y * size + left) * 4] === 0) left++;
    while (right >= left && pixels[(y * size + right) * 4] === 0) right--;
    for (let x = left; x <= right; x++) {
      let cx = f(x / edge), cy = f(1 - f(y / edge));
      if (options.cie === 1) {
        const denominator = f(f(f(2 * cx) - f(8 * cy)) + 4);
        [cx, cy] = [f(f(3 * cx) / denominator), f(f(2 * cy) / denominator)];
      } else if (options.cie === 2) {
        const denominator = f(f(f(6 * cx) - f(16 * cy)) + 12);
        [cx, cy] = [f(f(9 * cx) / denominator), f(f(4 * cy) / denominator)];
      }
      const cz = f(1 - f(cx + cy));
      let rgb = transform(xyzToRgb, cx, cy, cz);
      const white = -Math.min(0, ...rgb);
      const max = white > 0 ? Math.trunc(f(65535 * options.contrast!)) : 65535;
      if (white > 0) rgb = rgb.map(c => f(c + white));
      const peak = Math.max(...rgb);
      for (let channel = 0; channel < 3; channel++) {
        let c = peak > 0 ? f(rgb[channel]! / peak) : rgb[channel]!;
        if (options.corrgamma) c = f(c < toe ? c * toeScale : 1.099 * Math.pow(c, 0.45) - 0.099);
        pixels[(y * size + x) * 4 + channel] = Math.trunc(f(max * c));
      }
      pixels[(y * size + x) * 4 + 3] = 65535;
    }
  }
  // Accumulate separately from the background: occupied bins replace its colors.
  const counts = new Uint32Array(size * size);
  const intensity = Math.trunc(f(options.intensity! * 65535));
  for (let p = 0; p < frame.width * frame.height; p++) {
    if (p % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
    const rgb = [0, 1, 2].map(c => f(f(frame.data[p * 4 + c]! + f(0.01)) * f(1 / 255)));
    const [x, y, z] = transform(rgbToXyz, rgb[0]!, rgb[1]!, rgb[2]!);
    const scale = f(1 / f(f(x! + y!) + z!));
    const [cx, cy] = coordinates(f(x! * scale), f(y! * scale));
    const wx = Math.trunc(f(edge * cx)), wy = Math.trunc(f(edge - f(edge * cy)));
    if (wx >= 0 && wy >= 0 && wx < size && wy < size) {
      const pos = wy * size + wx;
      // The high bit records occupied bins even when intensity is zero.
      counts[pos] = 0x10000 | Math.min(65535, (counts[pos]! & 0xffff) + intensity);
    }
  }
  for (let p = 0; p < size * size; p++) {
    if (p % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
    if (counts[p]) {
      pixels.fill(counts[p]! & 0xffff, p * 4, p * 4 + 3);
      pixels[p * 4 + 3] = 65535;
    }
  }
  const reverseLine = (x0: number, y0: number, x1: number, y1: number) => {
    const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let error = Math.trunc((dx > dy ? dx : -dy) / 2);
    for (;;) {
      if (x0 >= 0 && y0 >= 0 && x0 < size && y0 < size) {
        const offset = (y0 * size + x0) * 4;
        for (let c = 0; c < 3; c++) pixels[offset + c] = 65535 - pixels[offset + c]!;
        pixels[offset + 3] = 65535;
      }
      if (x0 === x1 && y0 === y1) break;
      const previous = error;
      if (previous > -dx) { error -= dy; x0 += sx; }
      if (previous < dy) { error += dx; y0 += sy; }
    }
  };
  const point = (x: number, y: number): [number, number] => {
    const [cx, cy] = coordinates(x, y);
    return [Math.trunc(f(edge * cx)), edge - Math.trunc(f(edge * cy))];
  };
  if (options.showwhite) {
    const [x, y] = point(system[6]!, system[7]!);
    const near = Math.trunc(3 * size / 512), far = Math.trunc(10 * size / 512);
    reverseLine(x + near, y, x + far, y); reverseLine(x - near, y, x - far, y);
    reverseLine(x, y + near, x, y + far); reverseLine(x, y - near, x, y - far);
  }
  for (const [index, system] of primaries.entries()) if (options.gamuts! & (1 << index)) {
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    const [rx, ry] = point(system[0]!, system[1]!), [gx, gy] = point(system[2]!, system[3]!), [bx, by] = point(system[4]!, system[5]!);
    reverseLine(rx, ry, gx, gy); reverseLine(gx, gy, bx, by); reverseLine(bx, by, rx, ry);
  }
  const data = new Uint8Array(size * size * 4);
  for (let p = 0; p < size * size; p++) {
    if (p % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
    for (let c = 0; c < 4; c++) data[p * 4 + c] = pixels[p * 4 + c]! >> 8;
  }
  const { native: ignoredNative, ...rest } = frame;
  return { ...rest, width: size, height: size, data };
}
