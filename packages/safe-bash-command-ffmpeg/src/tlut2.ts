import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { compileFilterExpressionSteps, type FilterExpression } from "./filter-expression-syntax.js";
import { parseFilterExpressionSteps } from "./filter-expression.js";

export async function tlut2(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const expressions = ["x", "x", "x", "x"];
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? `c${index}` : part.slice(0, separator).trim();
    const plane = ["c0", "c1", "c2", "c3"].indexOf(key);
    if (plane < 0) throw new Error(`tlut2: unsupported option ${key}`);
    expressions[plane] = (separator < 0 ? part : part.slice(separator + 1)).trim();
  }
  const output: MediaVideoFrame[] = [];
  const compiled: FilterExpression[] = [];
  // Reserve a conservative bound for syntax nodes and expression evaluation scratch.
  const expressionBytes = expressions.reduce((bytes, expression) => bytes + expression.length * 256, 0);
  let retained = 0;
  try {
    budget.allocateMemory(expressionBytes);
    for (const expression of expressions) {
      const compilation = compileFilterExpressionSteps(expression, "tlut2");
      let step;
      do {
        await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
        step = compilation.next();
      } while (!step.done);
      compiled.push(step.value);
    }
    for (const [index, frame] of frames.entries()) {
      await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
      const { width, height, native } = frame;
      const size = width * height;
      const planes = native?.format === 79 ? 4 : native?.format === 5 ? 3 : 1;
      if (!native || ![8, 5, 79].includes(native.format) || native.rgba !== frame.data ||
          native.width !== width || native.height !== height || native.pixels.length !== size * planes) {
        throw new Error("tlut2: requires retained 8-bit gray, YUV444P or YUVA444P input");
      }
      // The first input only primes history; subsequent outputs retain current timing.
      if (index === 0) continue;
      const previous = frames[index - 1]!;
      if (previous.width !== width || previous.height !== height || previous.native!.format !== native.format ||
          previous.native!.colorspace !== native.colorspace || previous.native!.fullRange !== native.fullRange) {
        throw new Error("tlut2: adjacent frames must have matching dimensions and pixel formats");
      }
      budget.recordFrame(width, height);
      retained += size * (planes + 4);
      budget.allocateMemory(size * (planes + 4));
      const pixels = new Uint8Array(size * planes);
      const data = new Uint8Array(size * 4);
      const variables = { x: 0, y: 0, w: width, h: height, bdx: 8, bdy: 8 };
      for (let plane = 0; plane < planes; plane++) {
        for (let offset = 0; offset < size; offset++) {
          if (offset % 1024 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
          const position = plane * size + offset;
          variables.x = native.pixels[position]!;
          variables.y = previous.native!.pixels[position]!;
          let value = variables.x;
          if (expressions[plane] !== "x") {
            const evaluation = parseFilterExpressionSteps(compiled[plane]!, "tlut2", variables);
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
            const chunk = { ...native, width: count, height: 1, pixels: chunkPixels.subarray(0, count * planes), rgba };
            rgba.set(scaleVideoPicture({ width: count, height: 1, data: rgba, native: chunk }, count, 1)!);
            budget.checkCpu(); signal?.throwIfAborted();
          }
        } finally { budget.releaseMemory(scratch); }
      }
      output.push({ ...frame, data, native: { ...native, pixels, rgba: data } });
    }
    return output;
  } catch (error) {
    budget.releaseMemory(retained);
    throw error;
  } finally {
    budget.releaseMemory(expressionBytes);
  }
}
