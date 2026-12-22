import { yuv420pToRgba, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterBoolean } from "./filter-boolean.js";
import { parseFilterExpressionSteps } from "./filter-expression.js";
import { compileFilterExpressionSteps } from "./filter-expression-syntax.js";

type QuantizedFrame = MediaVideoFrame & { quantizers?: Int8Array };

export async function* qp(
  frames: Iterable<QuantizedFrame> | AsyncIterable<QuantizedFrame>, argument: string,
  budget: MediaBudgetTracker, signal?: AbortSignal
): AsyncGenerator<QuantizedFrame> {
  if (!argument) { yield* frames; return; }
  const expression = argument.startsWith("qp=") ? argument.slice(3) : argument;
  const scratch = expression.length * 128;
  try {
    budget.allocateMemory(scratch);
    const compilation = compileFilterExpressionSteps(expression, "qp");
    let compiled = compilation.next();
    while (!compiled.done) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      compiled = compilation.next();
    }
    for await (const frame of frames) {
      signal?.throwIfAborted(); budget.checkCpu();
      const width = Math.ceil(frame.width / 16), height = Math.ceil(frame.height / 16);
      const bytes = width * height;
      let retained = false;
      try {
        budget.allocateMemory(bytes);
        const quantizers = new Int8Array(bytes);
        for (let i = 0; i < bytes; i++) {
          if (i % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const evaluation = parseFilterExpressionSteps(compiled.value, "qp", {
            known: frame.quantizers ? 1 : 0, qp: frame.quantizers?.[i] ?? -129,
            x: i % width, y: Math.floor(i / width), w: width, h: height
          });
          let value = evaluation.next();
          while (!value.done) {
            await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
            value = evaluation.next();
          }
          // FFmpeg rounds single-precision QPs to nearest even, then stores signed bytes.
          const number = Math.fround(value.value), lower = Math.floor(number);
          quantizers[i] = number - lower === 0.5 ? lower + (lower & 1) : Math.round(number);
        }
        retained = true;
        yield { ...frame, quantizers };
      } finally {
        if (!retained) budget.releaseMemory(bytes);
      }
    }
  } finally {
    budget.releaseMemory(scratch);
  }
}

export async function* codecview(
  frames: Iterable<QuantizedFrame> | AsyncIterable<QuantizedFrame>, argument: string,
  budget: MediaBudgetTracker, signal?: AbortSignal
): AsyncGenerator<QuantizedFrame> {
  let enabled = false;
  for (const option of argument ? argument.split(":") : []) {
    if (!option.startsWith("qp=")) throw new Error("codecview: supported option is qp");
    enabled = parseFilterBoolean(option.slice(3), "codecview: invalid qp");
  }
  for await (const frame of frames) {
    signal?.throwIfAborted(); budget.checkCpu();
    if (!enabled || !frame.quantizers) { yield frame; continue; }
    const source = frame.native;
    if (!source || source.rgba !== frame.data || source.width !== frame.width || source.height !== frame.height || source.format !== 0) {
      throw new Error("codecview: requires retained YUV420P input");
    }
    const { width, height } = frame;
    const lumaSize = width * height, chromaWidth = Math.ceil(width / 2), chromaHeight = Math.ceil(height / 2);
    const chromaSize = chromaWidth * chromaHeight, stride = Math.ceil(width / 16);
    const bytes = source.pixels.length + lumaSize * 4;
    const scratch = width * 8;
    let retained = false;
    try {
      budget.allocateMemory(bytes + scratch);
      const pixels = new Uint8Array(source.pixels.length);
      const data = new Uint8Array(lumaSize * 4);
      for (let i = 0; i < lumaSize; i += 4096) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        pixels.set(source.pixels.subarray(i, Math.min(i + 4096, lumaSize)), i);
      }
      for (let i = 0; i < chromaSize; i++) {
        if (i % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const block = (Math.floor(i / chromaWidth) >> 3) * stride + ((i % chromaWidth) >> 3);
        const value = Math.trunc((frame.quantizers[block]! >> 1) * 128 / 31);
        pixels[lumaSize + i] = pixels[lumaSize + chromaSize + i] = value;
      }
      // Convert two luma rows at a time so cancellation and scratch storage stay bounded.
      for (let y = 0; y < height; y += 2) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        const rows = Math.min(2, height - y), chroma = y / 2 * chromaWidth;
        data.set(yuv420pToRgba(pixels.subarray(y * width, (y + rows) * width),
          pixels.subarray(lumaSize + chroma, lumaSize + chroma + chromaWidth),
          pixels.subarray(lumaSize + chromaSize + chroma, lumaSize + chromaSize + chroma + chromaWidth),
          width, rows, 1, 1, source.fullRange === 1), y * width * 4);
      }
      retained = true;
      yield { ...frame, data, native: { ...source, pixels, rgba: data } };
    } finally {
      budget.releaseMemory(scratch + (retained ? 0 : bytes));
    }
  }
}
