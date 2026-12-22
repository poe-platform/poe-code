import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { compileFilterExpressionSteps, type FilterExpression } from "./filter-expression-syntax.js";
import { parseFilterExpressionSteps } from "./filter-expression.js";

export async function lut2(
  main: MediaVideoFrame[], reference: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  let nearest = false;
  const expressions = ["x", "x", "x", "x"];
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? `c${index}` : part.slice(0, separator).trim();
    if (key === "ts_sync_mode") {
      const value = part.slice(separator + 1).trim();
      if (!["default", "nearest", "0", "1"].includes(value)) throw new Error("lut2: invalid ts_sync_mode");
      nearest = value === "nearest" || value === "1";
      continue;
    }
    const plane = ["c0", "c1", "c2", "c3"].indexOf(key);
    if (plane < 0) throw new Error(`lut2: unsupported option ${key}`);
    expressions[plane] = (separator < 0 ? part : part.slice(separator + 1)).trim();
  }
  if (main.length && !reference.length) throw new Error("lut2: requires a reference frame");
  const output: MediaVideoFrame[] = [];
  const compiled: FilterExpression[] = [];
  // Reserve a conservative bound for syntax nodes and expression evaluation scratch.
  const expressionBytes = expressions.reduce((bytes, expression) => bytes + expression.length * 256, 0);
  let retained = 0, referenceIndex = -1;
  try {
    budget.allocateMemory(expressionBytes);
    for (const expression of expressions) {
      const compilation = compileFilterExpressionSteps(expression, "lut2");
      let step;
      do {
        await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
        step = compilation.next();
      } while (!step.done);
      compiled.push(step.value);
    }
    for (let index = 0; index < main.length || referenceIndex + 1 < reference.length; index++) {
      const frame = main[index] ?? main.at(-1);
      if (!frame) break;
      // Main timestamps drive output, then remaining reference timestamps repeat
      // the final main picture. Keep only a cursor into the decoded inputs.
      await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
      const timing = main[index] ?? reference[referenceIndex + 1]!;
      while (reference[referenceIndex + 1]) {
        const next = reference[referenceIndex + 1]!, previous = reference[referenceIndex];
        // Midpoint ties choose the earlier reference, as in FFmpeg framesync.
        if (next.ptsSeconds > timing.ptsSeconds + 1e-9 && !(nearest && previous &&
            next.ptsSeconds - timing.ptsSeconds < timing.ptsSeconds - previous.ptsSeconds - 1e-9)) break;
        referenceIndex++;
        if (referenceIndex % 4096 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
      }
      if (referenceIndex < 0) continue;
      const other = reference[referenceIndex]!;
      const { width, height, native } = frame;
      const size = width * height;
      const planes = native?.format === 79 ? 4 : native?.format === 5 ? 3 : 1;
      if (other.width !== width || other.height !== height) throw new Error("lut2: inputs must have matching dimensions");
      if ([frame, other].some(input => !input.native || ![8, 5, 79].includes(input.native.format) ||
          input.native.format !== native?.format || input.native.rgba !== input.data ||
          input.native.width !== width || input.native.height !== height || input.native.pixels.length !== size * planes)) {
        throw new Error("lut2: requires matching retained 8-bit gray, YUV444P or YUVA444P inputs");
      }
      budget.recordFrame(width, height);
      retained += size * (planes + 4) + 136;
      budget.allocateMemory(size * (planes + 4) + 136);
      const pixels = new Uint8Array(size * planes);
      const data = new Uint8Array(size * 4);
      const variables = { x: 0, y: 0, w: width, h: height, bdx: 8, bdy: 8 };
      for (let plane = 0; plane < planes; plane++) {
        for (let offset = 0; offset < size; offset++) {
          if (offset % 1024 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
          const position = plane * size + offset;
          variables.x = native!.pixels[position]!;
          variables.y = other.native!.pixels[position]!;
          let value = variables.x;
          if (expressions[plane] !== "x") {
            const evaluation = parseFilterExpressionSteps(compiled[plane]!, "lut2", variables);
            let step = evaluation.next();
            while (!step.done) {
              await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
              step = evaluation.next();
            }
            value = Math.max(0, Math.min(255, Math.trunc(step.value)));
          }
          pixels[position] = value;
          if (planes === 1) {
            data[offset * 4] = data[offset * 4 + 1] = data[offset * 4 + 2] = value;
            data[offset * 4 + 3] = 255;
          }
        }
      }
      if (planes > 1) {
        // Convert bounded strips, accounting for JS buffers and native input/output scratch.
        const chunkSize = Math.min(size, 4096), scratch = chunkSize * (planes * 2 + 8) + 128;
        try {
          budget.allocateMemory(scratch);
          const chunkPixels = new Uint8Array(chunkSize * planes);
          for (let start = 0; start < size; start += chunkSize) {
            await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
            const count = Math.min(chunkSize, size - start);
            for (let plane = 0; plane < planes; plane++) {
              chunkPixels.set(pixels.subarray(plane * size + start, plane * size + start + count), plane * count);
            }
            const rgba = data.subarray(start * 4, (start + count) * 4);
            const chunk = { ...native!, width: count, height: 1, pixels: chunkPixels.subarray(0, count * planes), rgba };
            rgba.set(scaleVideoPicture({ width: count, height: 1, data: rgba, native: chunk }, count, 1)!);
            budget.checkCpu(); signal?.throwIfAborted();
          }
        } finally { budget.releaseMemory(scratch); }
      }
      output.push({ ...frame, ptsSeconds: timing.ptsSeconds, data, native: { ...native!, pixels, rgba: data } });
    }
    return output;
  } catch (error) {
    budget.releaseMemory(retained);
    throw error;
  } finally {
    budget.releaseMemory(expressionBytes);
  }
}
