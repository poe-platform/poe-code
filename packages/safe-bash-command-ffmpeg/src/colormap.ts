import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";

// The kernel and stored coefficients use float32; the linear solve uses doubles.
const f = Math.fround;
function distance(r: number, g: number, b: number, colors: Float32Array, offset: number, weighted: boolean): number {
  const dr = f(r - colors[offset]!), dg = f(g - colors[offset + 1]!), db = f(b - colors[offset + 2]!);
  const mean = f(f(r + colors[offset]!) * 0.5);
  const red = f(dr * dr), green = f(dg * dg), blue = f(db * db);
  return f(Math.sqrt(weighted
    ? f(f(f(red * f(2 + mean)) + f(green * 4)) + f(blue * f(3 - mean)))
    : f(f(red + green) + blue)));
}

export async function colormap(
  main: MediaVideoFrame[], source: MediaVideoFrame[], target: MediaVideoFrame[],
  argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  let patchWidth = 64, patchHeight = 64, patches = 0, relative = false, weighted = false;
  for (const [index, part] of (argument ? argument.split(":") : []).entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["patch_size", "nb_patches", "type", "kernel"][index] : part.slice(0, separator).trim();
    const text = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key === "patch_size") {
      const size = text.split("x").map(Number);
      if (size.length !== 2 || size.some(value => !Number.isSafeInteger(value) || value < 1)) throw new Error("colormap: invalid patch_size");
      [patchWidth, patchHeight] = size as [number, number];
    } else if (key === "nb_patches" || key === "type" || key === "kernel") {
      const value = parseFilterExpression(text, "colormap", { relative: 0, absolute: 1, euclidean: 0, weuclidean: 1 });
      if (!text || !Number.isInteger(value) || value < 0 || value > (key === "nb_patches" ? 64 : 1)) throw new Error(`colormap: invalid ${key}`);
      if (key === "nb_patches") patches = value;
      else if (key === "type") relative = value === 0;
      else weighted = value === 1;
    } else throw new Error(`colormap: unsupported option ${key}`);
  }
  if (!main.length || !source.length || !target.length) return [];
  const inputs = [main, source, target];
  const indices = [0, 0, 0];
  let timestamp = Math.max(...inputs.map(frames => frames[0]!.ptsSeconds));
  const output: MediaVideoFrame[] = [];
  let retained = 0, work = 0;
  try {
    while (Number.isFinite(timestamp)) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const frames = inputs.map((frames, index) => {
        while (frames[indices[index]! + 1] && frames[indices[index]! + 1]!.ptsSeconds <= timestamp + 1e-9) indices[index]!++;
        return frames[indices[index]!]!;
      });
      const next = Math.min(...inputs.map((frames, index) => frames[indices[index]! + 1]?.ptsSeconds ?? Infinity));
      const frame = frames[0]!;
      const views = frames.map(input => {
        const native = input.native;
        if (!native || ![175, 177].includes(native.format) || native.rgba !== input.data ||
            native.width !== input.width || native.height !== input.height ||
            native.pixels.length !== input.width * input.height * (native.format === 175 ? 12 : 16)) {
          throw new Error("colormap: requires retained planar float RGB input");
        }
        return new DataView(native.pixels.buffer, native.pixels.byteOffset, native.pixels.byteLength);
      });
      const columns = Math.max(0, Math.ceil((frames[1]!.width - Math.floor(patchWidth / 2)) / patchWidth));
      const rows = Math.max(0, Math.ceil((frames[1]!.height - Math.floor(patchHeight / 2)) / patchHeight));
      const count = Math.min(64, patches || 64, columns * rows);
      if (count < 5) throw new Error("colormap: radial interpolation requires at least five patches");
      const targetColumns = Math.max(0, Math.ceil((frames[2]!.width - Math.floor(patchWidth / 2)) / patchWidth));
      const targetRows = Math.max(0, Math.ceil((frames[2]!.height - Math.floor(patchHeight / 2)) / patchHeight));
      if (targetColumns * targetRows < count) throw new Error("colormap: target chart has too few patches");
      const size = count + 4;
      const scratch = count * 28 + size * 24 + size * size * 8;
      try {
        budget.allocateMemory(scratch);
        const colors = new Float32Array(count * 3), targets = new Float32Array(count * 3);
        const coefficients = new Float32Array(size * 3), distances = new Float32Array(count);
        const matrix = new Float64Array(size * size), rhs = new Float64Array(size), pivot = new Int32Array(size);
        for (let patch = 0; patch < count; patch++) {
          for (let chart = 1; chart <= 2; chart++) {
            const input = frames[chart]!, columns = chart === 1 ? Math.max(1, Math.ceil((input.width - Math.floor(patchWidth / 2)) / patchWidth)) : targetColumns;
            const pixel = (Math.floor(patchHeight / 2) + Math.floor(patch / columns) * patchHeight) * input.width
              + Math.floor(patchWidth / 2) + patch % columns * patchWidth;
            for (let channel = 0; channel < 3; channel++) {
              const value = views[chart]!.getFloat32(((channel + 2) % 3 * input.width * input.height + pixel) * 4, true);
              (chart === 1 ? colors : targets)[patch * 3 + channel] = value;
            }
          }
        }
        for (let row = 0; row < count; row++) {
          for (let column = 0; column < count; column++) {
            matrix[row * size + column] = distance(colors[row * 3]!, colors[row * 3 + 1]!, colors[row * 3 + 2]!, colors, column * 3, weighted);
          }
          for (let term = 0; term < 4; term++) {
            matrix[row * size + count + term] = matrix[(count + term) * size + row] = term === 0 ? 1 : colors[row * 3 + term - 1]!;
          }
        }
        let nonsingular = true;
        for (let column = 0; column < size; column++) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          let selected = column;
          for (let row = column + 1; row < size; row++) {
            if (Math.abs(matrix[row * size + column]!) > Math.abs(matrix[selected * size + column]!)) selected = row;
          }
          pivot[column] = selected;
          for (let j = column; j < size; j++) {
            const value = matrix[column * size + j]!;
            matrix[column * size + j] = matrix[selected * size + j]!;
            matrix[selected * size + j] = value;
          }
          const diagonal = matrix[column * size + column]!;
          if (diagonal === 0) { nonsingular = false; break; }
          for (let row = column + 1; row < size; row++) {
            matrix[row * size + column] = matrix[row * size + column]! / -diagonal;
            for (let j = column + 1; j < size; j++) matrix[row * size + j] = matrix[row * size + j]! + matrix[row * size + column]! * matrix[column * size + j]!;
          }
        }
        for (let channel = 0; channel < 3; channel++) {
          if (!nonsingular) { coefficients[(count + channel + 1) * 3 + channel] = 1; continue; }
          rhs.fill(0);
          for (let row = 0; row < count; row++) rhs[row] = relative ? f(colors[row * 3 + channel]! + targets[row * 3 + channel]!) : targets[row * 3 + channel]!;
          for (let column = 0; column < size - 1; column++) {
            const selected = pivot[column]!, value = rhs[selected]!;
            rhs[selected] = rhs[column]!;
            rhs[column] = value;
            for (let row = column + 1; row < size; row++) rhs[row] = rhs[row]! + matrix[row * size + column]! * value;
          }
          for (let column = size - 1; column >= 0; column--) {
            rhs[column] = rhs[column]! / matrix[column * size + column]!;
            for (let row = 0; row < column; row++) rhs[row] = rhs[row]! - matrix[row * size + column]! * rhs[column]!;
          }
          for (let row = 0; row < size; row++) coefficients[row * 3 + channel] = rhs[row]!;
        }
        const native = frame.native!, area = frame.width * frame.height;
        const bytes = native.pixels.length + frame.data.length;
        budget.recordFrame(frame.width, frame.height);
        retained += bytes;
        budget.allocateMemory(bytes);
        const pixels = new Uint8Array(native.pixels.length), data = new Uint8Array(frame.data.length);
        const view = new DataView(pixels.buffer);
        for (let pixel = 0; pixel < area; pixel++) {
          const r = views[0]!.getFloat32((area * 2 + pixel) * 4, true);
          const g = views[0]!.getFloat32(pixel * 4, true), b = views[0]!.getFloat32((area + pixel) * 4, true);
          for (let patch = 0; patch < count; patch++) {
            if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            distances[patch] = distance(r, g, b, colors, patch * 3, weighted);
          }
          for (let channel = 0; channel < 3; channel++) {
            let value = f(coefficients[count * 3 + channel]! + f(f(f(coefficients[(count + 1) * 3 + channel]! * r)
              + f(coefficients[(count + 2) * 3 + channel]! * g)) + f(coefficients[(count + 3) * 3 + channel]! * b)));
            for (let patch = 0; patch < count; patch++) {
              if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
              value = f(value + f(distances[patch]! * coefficients[patch * 3 + channel]!));
            }
            view.setFloat32(((channel + 2) % 3 * area + pixel) * 4, value, true);
          }
          if (native.format === 177) view.setFloat32((area * 3 + pixel) * 4, views[0]!.getFloat32((area * 3 + pixel) * 4, true), true);
        }
        // Bound the scaler's native copies and yield between small preview chunks.
        const planes = native.format === 175 ? 3 : 4, chunkSize = Math.min(area, 1024);
        const previewBytes = chunkSize * (planes * 8 + 8) + 128;
        try {
          budget.allocateMemory(previewBytes);
          const chunkPixels = new Uint8Array(chunkSize * planes * 4);
          for (let start = 0; start < area; start += chunkSize) {
            await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
            const length = Math.min(chunkSize, area - start);
            for (let plane = 0; plane < planes; plane++) chunkPixels.set(pixels.subarray((plane * area + start) * 4, (plane * area + start + length) * 4), plane * length * 4);
            const rgba = data.subarray(start * 4, (start + length) * 4);
            const chunk = { ...native, pixels: chunkPixels.subarray(0, length * planes * 4), rgba, width: length, height: 1 };
            rgba.set(scaleVideoPicture({ data: rgba, width: length, height: 1, native: chunk }, length, 1)!);
          }
        } finally { budget.releaseMemory(previewBytes); }
        output.push({ ...frame, data, native: { ...native, pixels, rgba: data }, ptsSeconds: timestamp,
          durationSeconds: (Number.isFinite(next) ? next : Math.max(...frames.map(frame => frame.ptsSeconds + frame.durationSeconds))) - timestamp });
      } finally { budget.releaseMemory(scratch); }
      timestamp = next;
    }
    return output;
  } catch (error) {
    budget.releaseMemory(retained);
    throw error;
  }
}
