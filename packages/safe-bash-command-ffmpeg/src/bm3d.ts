/* BM3D basic and final estimates, adapted from FFmpeg's vf_bm3d.c.
 * Copyright (c) 2015-2016 mawen1250
 * Copyright (c) 2018 Paul B Mahol
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { bm3dDct } from "./bm3d-dct.js";
import { parseFilterExpression } from "./filter-expression.js";

export async function bm3d(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal, reference?: MediaVideoFrame[]
): Promise<MediaVideoFrame[]> {
  const options = { sigma: 1, block: 16, bstep: 4, group: 1, range: 9, mstep: 1, thmse: 0, hdthr: 2.7, estim: 0, ref: 0, planes: 7 };
  const keys = Object.keys(options) as (keyof typeof options)[];
  const bounds = [[0, 99999.9], [8, 64], [1, 64], [1, 256], [1, 2147483647], [1, 64], [0, 2147483647], [0, 2147483647], [0, 1], [0, 1], [0, 15]];
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? keys[position++] : keys.find(key => key === part.slice(0, separator).trim());
    if (!key) throw new Error("bm3d: unsupported option");
    if (separator >= 0) position = keys.indexOf(key) + 1;
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    const [min, max] = bounds[keys.indexOf(key)]!;
    const value = parseFilterExpression(text, "bm3d", { min: min!, max: max!, default: options[key], basic: 0, final: 1 });
    const integer = key !== "sigma" && key !== "thmse" && key !== "hdthr";
    if (!text || !Number.isFinite(value) || value < min! || value > max! || (integer && !Number.isInteger(value))) {
      throw new Error(`bm3d: invalid ${key}`);
    }
    options[key] = integer ? value : Math.fround(value);
  }
  const final = options.estim === 1;
  if (Boolean(options.ref || final) !== (reference !== undefined)) {
    throw new Error("bm3d: reference and final estimation require two video inputs");
  }
  if (reference && reference.length !== frames.length) throw new Error("bm3d: inputs must have matching frame counts");
  const { block, group, planes } = options;
  if (block % 2 || (group > 1 && group % 2)) throw new Error("bm3d: block and grouped transforms require even sizes");
  const step = Math.min(block, options.bstep), mstep = Math.min(options.mstep, options.range);
  const mse = options.thmse || Math.fround(400 + Math.fround(options.sigma * 80));
  const first = frames[0];
  if (!first) return frames;
  const { width, height } = first, size = width * height, area = block * block;
  if (width < block || height < block) throw new Error("bm3d: block exceeds frame dimensions");
  const gray = first.native?.format === 8, planeCount = gray ? 1 : 3;
  const active = (planes & ((1 << planeCount) - 1)) !== 0;
  // Weighted sample accumulators, transform/group buffers, cosine tables,
  // and a bounded sorted list of matches. Search positions are visited directly.
  const transformBytes = [block, group].reduce((bytes, length) =>
    bytes + length * 16 + (Math.floor(length / 4) + 1 + Math.floor(2.5 * length)) * 4, 0);
  const scratch = active ? (2 * size + (group > 1 ? area * group : 0) + area * (group + 1) + 2 * Math.max(block, group)) * 4 +
    (area + group * group + group) * 8 + group * 2 * 4 + transformBytes + (final ? 2 * area * group * 4 : 0) : 0;
  let outputBytes = 0;
  signal?.throwIfAborted(); budget.checkCpu();
  try {
    budget.allocateMemory(scratch);
    const num = new Float32Array(active ? size : 0), den = new Float32Array(active ? size : 0);
    const groupBuffers = new Float32Array(active && group > 1 ? area * group : 0);
    const buffer = new Float32Array(active ? area * group : 0), temp = new Float32Array(active ? area : 0);
    const referenceBuffer = new Float32Array(active && final ? area * group : 0);
    const referenceGroups = new Float32Array(referenceBuffer.length);
    const vector = new Float32Array(active ? Math.max(block, group) : 0), transformed = new Float32Array(vector.length);
    const cosBlock = new Float64Array(active ? area : 0), cosGroup = new Float64Array(active ? group * group : 0);
    const positions = new Int32Array(active ? group * 2 : 0), scores = new Float64Array(active ? group : 0);
    const transforms = [block, group].map(length => {
      const real = new Float64Array(active ? length : 0), imaginary = new Float64Array(real.length);
      const cosine = new Float32Array(active ? Math.floor(length / 4) + 1 : 0);
      const rotation = new Float32Array(active ? Math.floor(2.5 * length) : 0);
      for (let i = 0; i < cosine.length; i++) cosine[i] = i === length / 4 ? 0 : Math.cos(2 * Math.PI * i / length);
      for (let i = 0; i < 2 * length && active; i++) rotation[i] = Math.cos(Math.PI * i / (2 * length));
      for (let i = 0; i < length / 2 && active; i++) rotation[2 * length + i] = 0.5 / Math.sin(Math.PI * (2 * i + 1) / (2 * length));
      return { real, imaginary, cosine, rotation };
    });
    let work = 0;
    function* transform(length: number, cosine: Float64Array, inverse: boolean) {
      if (length >= 4 && !(length & (length - 1))) {
        const state = transforms[length === block ? 0 : 1]!;
        bm3dDct(vector, transformed, length, inverse, state.real, state.imaginary, state.cosine, state.rotation);
        work += length * (Math.log2(length) + 4);
        if (work >= 4096) { work = 0; yield; }
        return;
      }
      for (let k = 0; k < length; k++) {
        let sum = inverse ? vector[0]! / 2 : 0;
        for (let j = inverse ? 1 : 0; j < length; j++) {
          sum += vector[j]! * cosine[inverse ? j * length + k : k * length + j]!;
          if (++work % 4096 === 0) yield;
        }
        transformed[k] = inverse ? sum / length : 2 * sum;
      }
    }
    function* filter(source: Uint8Array, guide: Uint8Array, destination: Uint8Array, offset: number) {
      num.fill(0); den.fill(0);
      const right = width - block, bottom = height - block;
      const searchRange = Math.floor(options.range / mstep) * mstep;
      const threshold = Math.fround(Math.fround(options.hdthr * options.sigma) * Math.SQRT2 * 4 * area / 255);
      const thresholds = [threshold, Math.fround(threshold * Math.fround(Math.SQRT2)), Math.fround(threshold * 2), Math.fround(threshold * Math.fround(Math.sqrt(8)))];
      const maxDistance = mse * group * area * options.range * options.range / (255 * 255);
      // One ordered pass keeps aggregation and the retained group transform
      // deterministic across hosts, matching FFmpeg's single-thread estimate.
      for (let row = 0; row < bottom + step; row += step) {
        const y = Math.min(row, bottom);
        for (let column = 0; column < right + step; column += step) {
          const x = Math.min(column, right);
          let count = 1;
          positions[0] = x; positions[1] = y; scores[0] = 0;
          if (group > 1) {
            const left = x - Math.min(searchRange, Math.floor(x / mstep) * mstep);
            const last = x + Math.min(searchRange, Math.floor((right - x) / mstep) * mstep);
            const top = y - Math.min(searchRange, Math.floor(y / mstep) * mstep);
            const lowest = y + Math.min(searchRange, Math.floor((bottom - y) / mstep) * mstep);
            for (let sy = top; sy <= lowest; sy += mstep) for (let sx = left; sx <= last; sx += mstep) {
              if (sx === x && sy === y) continue;
              let distance = 0;
              for (let by = 0; by < block; by++) for (let bx = 0; bx < block; bx++) {
                const delta = guide[offset + (y + by) * width + x + bx]! - guide[offset + (sy + by) * width + sx + bx]!;
                distance += delta * delta;
                if (++work % 4096 === 0) yield;
              }
              if (distance === 0 || distance > maxDistance || (count === group && distance >= scores[count - 1]!)) continue;
              let slot = Math.min(count, group - 1);
              while (slot > 0 && scores[slot - 1]! > distance) {
                scores[slot] = scores[slot - 1]!;
                positions[2 * slot] = positions[2 * (slot - 1)]!; positions[2 * slot + 1] = positions[2 * (slot - 1) + 1]!;
                slot--;
              }
              scores[slot] = distance; positions[2 * slot] = sx; positions[2 * slot + 1] = sy;
              count = Math.min(group, count + 1);
            }
          }
          for (let pass = 0; pass < (final ? 2 : 1); pass++) {
            const input = pass ? guide : source, coefficients = pass ? referenceBuffer : buffer;
            for (let k = 0; k < count; k++) {
              for (let by = 0; by < block; by++) {
                for (let bx = 0; bx < block; bx++) vector[bx] = input[offset + (positions[2 * k + 1]! + by) * width + positions[2 * k]! + bx]!;
                yield* transform(block, cosBlock, false);
                for (let bx = 0; bx < block; bx++) temp[bx * block + by] = transformed[bx]!;
              }
              for (let bx = 0; bx < block; bx++) {
                vector.set(temp.subarray(bx * block, (bx + 1) * block));
                yield* transform(block, cosBlock, false);
                coefficients.set(transformed.subarray(0, block), k * area + bx * block);
              }
            }
          }
          let retained = 0, wienerNorm = 0;
          const sigmaSquared = Math.fround(options.sigma * options.sigma);
          for (let bx = 0; bx < block; bx++) for (let by = 0; by < block; by++) {
            const groupOffset = (bx * block + by) * group;
            if (final) {
              for (let k = 0; k < group; k++) vector[k] = k < count ? referenceBuffer[k * area + bx * block + by]! : referenceGroups[groupOffset + k]!;
              if (group > 1) { yield* transform(group, cosGroup, false); vector.set(transformed.subarray(0, group)); }
              // FFmpeg retains unmatched reference coefficients in the forward transform domain.
              referenceGroups.set(vector.subarray(0, group), groupOffset);
            }
            for (let k = 0; k < group; k++) vector[k] = k < count ? buffer[k * area + bx * block + by]! : groupBuffers[groupOffset + k]!;
            if (group > 1) { yield* transform(group, cosGroup, false); vector.set(transformed.subarray(0, group)); }
            for (let k = 0; k < count; k++) {
              if (final) {
                const coefficient = referenceGroups[groupOffset + k]!;
                const squared = Math.fround(coefficient * coefficient);
                let weight = Math.fround(squared / Math.fround(squared + sigmaSquared));
                if (Number.isNaN(weight)) weight = 1;
                vector[k] = Math.fround(vector[k]! * weight);
                wienerNorm = Math.fround(wienerNorm + Math.fround(weight * weight));
              } else if (Math.abs(vector[k]!) > thresholds[Number(bx === 0) + Number(by === 0) + Number(k === 0)]!) retained++;
              else vector[k] = 0;
            }
            if (group > 1) { yield* transform(group, cosGroup, true); vector.set(transformed.subarray(0, group)); }
            if (group > 1) groupBuffers.set(vector.subarray(0, group), groupOffset);
            for (let k = 0; k < count; k++) buffer[k * area + bx * block + by] = vector[k]!;
          }
          const weight = Math.fround(final ? 1 / Math.max(wienerNorm, Math.fround(1e-15)) : retained < 1 ? 1 : 1 / retained);
          for (let k = 0; k < count; k++) {
            for (let bx = 0; bx < block; bx++) {
              vector.set(buffer.subarray(k * area + bx * block, k * area + (bx + 1) * block));
              yield* transform(block, cosBlock, true);
              for (let by = 0; by < block; by++) temp[by * block + bx] = transformed[by]!;
            }
            for (let by = 0; by < block; by++) {
              vector.set(temp.subarray(by * block, (by + 1) * block));
              yield* transform(block, cosBlock, true);
              for (let bx = 0; bx < block; bx++) {
                // Native estimation aggregates all matched patches at the reference position.
                const index = (y + by) * width + x + bx;
                num[index] = Math.fround(num[index]! + Math.fround(transformed[bx]! * weight));
                den[index] = den[index]! + weight;
              }
            }
          }
        }
      }
      for (let i = 0; i < size; i++) {
        const value = Math.fround(num[i]! / den[i]!);
        const rounded = Math.floor(value), fraction = value - rounded;
        destination[offset + i] = Math.max(0, Math.min(255, fraction === 0.5 ? rounded + (rounded % 2) : Math.round(value)));
        if (++work % 4096 === 0) yield;
      }
    }
    for (const [length, cosine] of [[block, cosBlock], [group, cosGroup]] as const) {
      for (let i = 0; i < cosine.length; i++) {
        cosine[i] = Math.cos(Math.PI * Math.floor(i / length) * (2 * (i % length) + 1) / (2 * length));
        if (++work % 4096 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
      }
    }
    const output: MediaVideoFrame[] = [];
    for (const [index, frame] of frames.entries()) {
      await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
      const guide = reference?.[index] ?? frame;
      if (guide.ptsSeconds !== frame.ptsSeconds || guide.durationSeconds !== frame.durationSeconds) {
        throw new Error("bm3d: inputs must have matching timestamps and frame durations");
      }
      for (const input of [frame, guide]) {
        const native = input.native;
        if (input.width !== width || input.height !== height || !native || native.rgba !== input.data ||
          native.width !== width || native.height !== height || native.format !== (gray ? 8 : 5) || native.pixels.length !== size * planeCount) {
          throw new Error("bm3d: requires matching retained 8-bit gray or YUV444P frames");
        }
      }
      const native = frame.native!;
      if (!active) { output.push(frame); continue; }
      outputBytes += size * (planeCount + 4);
      budget.allocateMemory(size * (planeCount + 4));
      const pixels = new Uint8Array(native.pixels.length);
      for (let offset = 0; offset < pixels.length; offset += 65536) {
        pixels.set(native.pixels.subarray(offset, offset + 65536), offset);
        await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
      }
      for (let plane = 0; plane < planeCount; plane++) {
        if (!(planes & (1 << plane))) continue;
        for (const ignored of filter(native.pixels, guide.native!.pixels, pixels, plane * size)) {
          await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
        }
      }
      const filtered = { ...native, pixels };
      let data: Uint8Array;
      if (gray) {
        data = new Uint8Array(size * 4);
        for (let i = 0; i < size; i++) {
          if (i % 4096 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
          data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = pixels[i]!;
          data[i * 4 + 3] = 255;
        }
      } else data = scaleVideoPicture({ ...frame, native: filtered }, width, height)!;
      output.push({ ...frame, data, native: { ...filtered, rgba: data } });
    }
    outputBytes = 0;
    return output;
  } finally {
    budget.releaseMemory(scratch + outputBytes);
  }
}
