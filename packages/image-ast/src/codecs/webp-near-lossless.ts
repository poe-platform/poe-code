// Predictive and direct near-lossless preprocessing from libwebp 1.2.2.
// Copyright Google Inc. BSD license: see ../../LICENSE.webp.
// Reads and emitted pixels are bounded; no full-frame scratch allocation.
type Step = { position: number; length: number } | { data: Uint8Array };
type Steps<T> = Generator<Step, T, Uint8Array | undefined>;

function channel(pixel: number, shift: number): number { return pixel >>> shift & 255; }
function subtract(a: number, b: number): number {
  return (((a & 0xff00ff) - (b & 0xff00ff)) & 0xff00ff) |
    ((((a >>> 8 & 0xff00ff) - (b >>> 8 & 0xff00ff)) & 0xff00ff) << 8);
}
function green(pixel: number, sign: number): number {
  const g = pixel >>> 8 & 255;
  return (pixel & 0xff00ff00) | (((pixel >>> 16) + sign * g & 255) << 16) | ((pixel + sign * g) & 255);
}
function difference(a: number, b: number): number {
  let max = 0;
  for (let shift = 0; shift < 32; shift += 8) max = Math.max(max, Math.abs(channel(a, shift) - channel(b, shift)));
  return max;
}
const average = (a: number, b: number) => (((a ^ b) & 0xfefefefe) >>> 1) + (a & b);
function predict(mode: number, left: number, top: number, topLeft: number, topRight: number): number {
  switch (mode) {
    case 0: return 0xff000000;
    case 1: return left;
    case 2: return top;
    case 3: return topRight;
    case 4: return topLeft;
    case 5: return average(average(left, topRight), top);
    case 6: return average(left, topLeft);
    case 7: return average(left, top);
    case 8: return average(topLeft, top);
    case 9: return average(top, topRight);
    case 10: return average(average(left, topLeft), average(top, topRight));
    case 11: {
      let score = 0;
      for (let shift = 0; shift < 32; shift += 8)
        score += Math.abs(channel(top, shift) - channel(topLeft, shift)) - Math.abs(channel(left, shift) - channel(topLeft, shift));
      return score <= 0 ? left : top;
    }
    default: {
      let result = 0;
      const avg = average(left, top);
      for (let shift = 0; shift < 32; shift += 8) {
        const a = channel(avg, shift), tl = channel(topLeft, shift);
        const value = mode === 12 ? channel(left, shift) + channel(top, shift) - tl : a + Math.trunc((a - tl) / 2);
        result |= Math.max(0, Math.min(255, value)) << shift;
      }
      return result;
    }
  }
}
function component(value: number, prediction: number, boundary: number, step: number): number {
  const residual = (value - prediction) & 255, edge = (boundary - prediction) & 255;
  const lower = residual & ~(step - 1), upper = lower + step;
  const bias = ((boundary - value) & 255) < edge ? 1 : 0;
  if (residual - lower < upper - residual + bias)
    return residual > edge && lower <= edge ? lower + (step >> 1) : lower;
  return residual <= edge && upper > edge ? lower + (step >> 1) : upper & 255;
}
function quantize(value: number, prediction: number, step: number, maxDiff: number, subGreen: boolean): number {
  if (maxDiff <= 2) return value;
  while (step >= maxDiff) step >>= 1;
  const g = (channel(prediction, 8) + component(channel(value, 8), channel(prediction, 8), 255, step)) & 255;
  const greenDiff = subGreen ? (g - channel(value, 8)) & 255 : 0;
  let result = g << 8;
  for (const shift of [0, 16, 24]) {
    const original = channel(value, shift), p = channel(prediction, shift);
    const v = shift === 24 && (original === 0 || original === 255) ? original :
      (p + component((original - (shift === 24 ? 0 : greenDiff)) & 255, p, shift === 24 || !subGreen ? 255 : 255 - g, step)) & 255;
    result |= v << shift;
  }
  return result;
}
function slog(n: number): number { return n ? n * Math.log2(n) : 0; }
function entropy(counts: Uint32Array): number {
  let sum = 0, cost = 0, nonzero = 0, max = 0;
  for (const n of counts) { sum += n; cost -= slog(n); if (n) nonzero++; max = Math.max(max, n); }
  cost += slog(sum);
  if (nonzero <= 1) return 0;
  if (nonzero === 2) return .99 * sum + .01 * cost;
  const mix = nonzero === 3 ? .95 : nonzero === 4 ? .7 : .627;
  return Math.max(cost, mix * (2 * sum - max) + (1 - mix) * cost);
}
function predictionCost(counts: Uint32Array, accumulated: Uint32Array): number {
  let cost = 0;
  for (let c = 0; c < 4; c++) {
    let sum = 0, combined = 0, spatial = counts[c * 256]!, weight = .94;
    for (let i = 1; i < 16; i++, weight *= .6) spatial += weight * (counts[c * 256 + i]! + counts[c * 256 + 256 - i]!);
    let shannon = 0;
    for (let i = c * 256; i < (c + 1) * 256; i++) {
      const n = counts[i]!, both = n + accumulated[i]!;
      sum += n; combined += both; shannon -= slog(n) + slog(both);
    }
    cost += Math.fround(-.1 * spatial) + Math.fround(shannon + slog(sum) + slog(combined));
  }
  return Math.fround(cost);
}

export function* nearLosslessPixels(width: number, height: number, quality = 100, effort = 4, exact = true): Steps<void> {
  if (!Number.isInteger(quality) || quality < 0 || quality > 100) throw new RangeError("WebP near-lossless quality must be an integer from 0 to 100");
  const bits = 5 - Math.floor(quality / 20), length = width * height * 4;
  function* row(y: number, x = 0, count = width): Steps<Uint32Array> {
    const result = new Uint32Array(count);
    for (let at = 0; at < count; at += 1024) {
      const n = Math.min(1024, count - at), bytes = (yield { position: (y * width + x + at) * 4, length: n * 4 })!;
      for (let i = 0; i < n; i++) result[at + i] = !exact && bytes[i * 4 + 3] === 0 ? 0 :
        (bytes[i * 4 + 3]! << 24) | (bytes[i * 4]! << 16) | (bytes[i * 4 + 1]! << 8) | bytes[i * 4 + 2]!;
    }
    return result;
  }
  function* unchanged(): Steps<void> {
    for (let at = 0; at < length; at += 2044) yield { data: (yield { position: at, length: Math.min(2044, length - at) })! };
  }
  if (bits === 0 || effort === 0) { yield* unchanged(); return; }
  // The entropy choice matters: palette encoding never changes samples, direct
  // encoding rounds colors, and predictive encoding rounds prediction errors.
  const hist = Array.from({ length: 13 }, () => new Uint32Array(256)), colors = new Set<number>();
  let above: Uint32Array = new Uint32Array(width);
  let previous = 0;
  for (let y = 0; y < height; y++) {
    const current = yield* row(y);
    for (let x = 0; x < width; x++) {
      const p = current[x]!;
      if (colors.size <= 256) colors.add(p);
      if (x === 0 && y === 0) previous = p;
      const delta = subtract(p, previous); previous = p;
      if (delta === 0 || y > 0 && p === above[x]) continue;
      for (const [index, shift] of [[0, 24], [2, 8], [4, 16], [6, 0]] as const) {
        hist[index]![channel(p, shift)]!++; hist[index + 1]![channel(delta, shift)]!++;
      }
      for (const [value, base] of [[p, 8], [delta, 9]] as const) {
        hist[base]![(channel(value, 16) - channel(value, 8)) & 255]!++;
        hist[base + 2]![(channel(value, 0) - channel(value, 8)) & 255]!++;
      }
      hist[12]![Math.imul(p + (p >>> 19), 0x39c5fba7) >>> 24]!++;
    }
    above = current;
  }
  const palette = colors.size <= 256;
  let histoBits = (palette ? 9 : 7) - effort;
  while (Math.ceil(width / 2 ** histoBits) * Math.ceil(height / 2 ** histoBits) > 2600) histoBits++;
  const tileBits = Math.min(effort < 4 ? 6 : effort > 4 ? 4 : 5, Math.max(2, Math.min(9, histoBits))), tileSize = 1 << tileBits;
  for (const index of [1, 3, 5, 7, 9, 11]) hist[index]![0]!++;
  const costs = hist.map(entropy), tiles = Math.ceil(width / tileSize) * Math.ceil(height / tileSize);
  const modes = [costs[0]! + costs[2]! + costs[4]! + costs[6]!,
    costs[1]! + costs[3]! + costs[5]! + costs[7]! + tiles * Math.log2(14),
    costs[0]! + costs[2]! + costs[8]! + costs[10]!,
    costs[1]! + costs[3]! + costs[9]! + costs[11]! + tiles * Math.log2(24),
    palette ? costs[12]! + colors.size * 8 : Infinity];
  const mode = palette && colors.size <= 16 ? 4 : modes.indexOf(Math.min(...modes));
  if (mode === 4 || (mode % 2 === 1 && exact)) { yield* unchanged(); return; }
  let output = new Uint8Array(2044), used = 0;
  function* emit(values: Uint32Array): Steps<void> {
    for (const p of values) {
      output.set([p >>> 16 & 255, p >>> 8 & 255, p & 255, p >>> 24], used); used += 4;
      if (used === output.length) { yield { data: output }; output = new Uint8Array(2044); used = 0; }
    }
  }
  if (mode % 2 === 0) {
    // Cascaded three-row filters implement the native decreasing-bit passes.
    function* direct(strength: number): Steps<void> {
      const rows: Uint32Array[] = [];
      const source = strength === bits ? undefined : direct(strength + 1);
      for (let y = 0; y < height + 1; y++) {
        if (y < height) {
          if (!source) rows.push(yield* row(y));
          else {
            let next = source.next();
            while (!next.done && !("data" in next.value)) next = source.next(yield next.value);
            if (next.done || !("data" in next.value)) throw new Error("Incomplete near-lossless row");
            rows.push(new Uint32Array(next.value.data.buffer));
          }
        }
        if (y === 0) continue;
        const at = y - 1, current = rows[at === 0 ? 0 : 1]!, result = current.slice();
        if (at > 0 && at < height - 1 && (width >= 64 || height >= 64) && height >= 3) {
          const limit = 1 << strength;
          for (let x = 1; x < width - 1; x++) {
            if (Math.max(difference(current[x]!, current[x - 1]!), difference(current[x]!, current[x + 1]!), difference(current[x]!, rows[0]![x]!), difference(current[x]!, rows[2]![x]!)) < limit) continue;
            let p = 0;
            for (let shift = 0; shift < 32; shift += 8) {
              const v = channel(current[x]!, shift), biased = v + ((limit - 1) >> 1) + ((v >> strength) & 1);
              p |= (biased > 255 ? 255 : biased & ~(limit - 1)) << shift;
            }
            result[x] = p;
          }
        }
        yield { data: new Uint8Array(result.buffer) };
        if (at > 0) rows.shift();
      }
    }
    const source = direct(1); let next = source.next();
    while (!next.done) {
      if ("data" in next.value) { yield* emit(new Uint32Array(next.value.data.buffer)); next = source.next(); }
      else next = source.next(yield next.value);
    }
  } else {
    const subGreen = mode === 3, columns = Math.ceil(width / tileSize), selected = new Uint8Array(columns).fill(255), accumulated = new Uint32Array(1024);
    function process(current: Uint32Array, upper: Uint32Array, raw: Uint32Array, before: Uint32Array, after: Uint32Array,
      local: number, x: number, y: number, predictionMode: number): number {
      const p = current[local]!;
      const prediction = y === 0 ? x === 0 ? 0xff000000 : current[local - 1]! : x === 0 ? upper[local]! :
        predict(predictionMode, current[local - 1]!, upper[local]!, upper[local - 1]!, upper[local + 1]!);
      if (predictionMode !== 0 && x > 0 && x < width - 1 && y > 0 && y < height - 1) {
        const diff = Math.max(difference(raw[local]!, raw[local - 1]!), difference(raw[local]!, raw[local + 1]!), difference(raw[local]!, before[local]!), difference(raw[local]!, after[local]!));
        current[local] = quantize(p, prediction, 1 << bits, diff, subGreen);
      }
      if (current[local]! >>> 24 === 0) current[local] = prediction & 0xffffff;
      if (x === 0) upper[upper.length - 1] = current[local]!;
      return subtract(current[local]!, prediction);
    }
    let reconstructed: Uint32Array = new Uint32Array(width + 1), rawAbove: Uint32Array = new Uint32Array(width + 1);
    let rawCurrent = yield* row(0, 0, width + (height > 1 ? 1 : 0));
    for (let y = 0; y < height; y++) {
      if (y % tileSize === 0) {
        let leftMode = 255;
        for (let tx = 0; tx < columns; tx++) {
          const x = tx * tileSize, start = Math.max(0, x - 1), count = Math.min(tileSize, width - x), rows: Uint32Array[] = [];
          const firstY = Math.max(0, y - 1), lastY = Math.min(height - 1, y + tileSize);
          for (let ry = firstY; ry <= lastY; ry++) rows.push(yield* row(ry, start, Math.min(count + (x > 0 ? 1 : 0) + 1, width * (height - ry) - start)));
          let best = Infinity, bestMode = 0, bestHistogram = new Uint32Array(1024);
          for (let candidate = 0; candidate < 14; candidate++) {
            const counts = new Uint32Array(1024);
            let upper = rows[0]!.map(p => subGreen ? green(p, -1) : p);
            for (let ry = y; ry < Math.min(y + tileSize, height); ry++) {
              const index = ry - firstY, raw = rows[index]!, current = raw.map(p => subGreen ? green(p, -1) : p);
              for (let rx = 0; rx < count; rx++) {
                const residual = process(current, upper, raw, rows[Math.max(0, index - 1)]!, rows[Math.min(rows.length - 1, index + 1)]!, rx + (x > 0 ? 1 : 0), x + rx, ry, candidate);
                for (let shift = 0; shift < 32; shift += 8) counts[shift * 32 + channel(residual, shift)]!++;
              }
              upper = current;
            }
            const cost = predictionCost(counts, accumulated) - (candidate === leftMode ? 15 : 0) - (candidate === selected[tx] ? 15 : 0);
            if (cost < best) { best = cost; bestMode = candidate; bestHistogram = counts; }
          }
          for (let i = 0; i < 1024; i++) accumulated[i]! += bestHistogram[i]!;
          selected[tx] = bestMode; leftMode = bestMode;
        }
      }
      const rawNext = y + 1 < height ? yield* row(y + 1, 0, width + (y + 2 < height ? 1 : 0)) : rawCurrent;
      const current = rawCurrent.map(p => subGreen ? green(p, -1) : p);
      for (let x = 0; x < width; x++) process(current, reconstructed, rawCurrent, rawAbove, rawNext, x, x, y, selected[x >> tileBits]!);
      yield* emit(current.subarray(0, width).map(p => subGreen ? green(p, 1) : p));
      reconstructed = current; rawAbove = rawCurrent; rawCurrent = rawNext;
    }
  }
  if (used) yield { data: output.slice(0, used) };
}
