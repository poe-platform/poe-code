import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpressionSteps } from "./filter-expression.js";

export async function vignette(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, sar: number, timescale: number, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { angle: "PI/5", x0: "w/2", y0: "h/2", mode: "forward", eval: "init", dither: "1", aspect: "1/1" };
  const keys = Object.keys(options);
  let position = 0;
  for (const part of argument ? argument.split(":") : []) {
    const separator = part.indexOf("=");
    let key = separator < 0 ? keys[position++] : part.slice(0, separator).trim();
    if (key === "a") key = "angle";
    if (key === undefined || !Object.hasOwn(options, key)) throw new Error(`vignette: unsupported option ${key}`);
    if (separator >= 0) position = keys.indexOf(key) + 1;
    const value = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (!value) throw new Error(`vignette: empty ${key}`);
    options[key as keyof typeof options] = value;
  }
  if (!["forward", "backward", "0", "1"].includes(options.mode)) throw new Error("vignette: invalid mode");
  if (!["init", "frame", "0", "1"].includes(options.eval)) throw new Error("vignette: invalid eval");
  const boolean = options.dither.toLowerCase();
  if (!["0", "1", "false", "true", "no", "yes", "off", "on"].includes(boolean)) throw new Error("vignette: invalid dither");
  const dither = ["1", "true", "yes", "on"].includes(boolean);
  const backward = options.mode === "backward" || options.mode === "1";
  const perFrame = options.eval === "frame" || options.eval === "1";
  const aspectWork = parseFilterExpressionSteps(options.aspect, "vignette aspect", {});
  let aspectResult = aspectWork.next();
  while (!aspectResult.done) {
    await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
    aspectResult = aspectWork.next();
  }
  const aspect = aspectResult.value;
  if (!(aspect > 0)) throw new Error("vignette: aspect must be positive");
  if (!(sar > 0)) sar = 1;
  const xscale = sar > 1 ? Math.fround(sar / aspect) : 1;
  const yscale = sar > 1 ? 1 : Math.fround(aspect / sar);
  const output: MediaVideoFrame[] = [];
  let factors: Float32Array | undefined;
  let width = 0, height = 0, scratch = 0, work = 0, random = 0;
  try {
    for (const [n, frame] of frames.entries()) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const native = frame.native?.rgba === frame.data && frame.native.width === frame.width &&
        frame.native.height === frame.height ? frame.native : undefined;
      if (native ? native.format !== 8 : pixelFormat !== "gray" && pixelFormat !== "gray8") {
        throw new Error("vignette: only 8-bit grayscale input is supported");
      }
      if (!factors) {
        ({ width, height } = frame);
        scratch = width * height * Float32Array.BYTES_PER_ELEMENT;
        budget.allocateMemory(scratch);
        factors = new Float32Array(width * height);
      } else if (width !== frame.width || height !== frame.height) {
        throw new Error("vignette: frames must have matching dimensions");
      }
      if (n === 0 || perFrame) {
        const variables = { w: width, h: height, n, t: frame.ptsSeconds,
          pts: frame.ptsSeconds * timescale, tb: 1 / timescale, r: 1 / frame.durationSeconds };
        const values: number[] = [];
        for (const expression of [options.angle, options.x0, options.y0]) {
          const evaluation = parseFilterExpressionSteps(expression, "vignette", variables);
          let result = evaluation.next();
          while (!result.done) {
            await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
            result = evaluation.next();
          }
          values.push(result.value);
        }
        // FFmpeg clips the angle as float32 and truncates scaled coordinates to integers.
        const angle = Math.fround(Math.min(Math.fround(Math.PI / 2), Math.max(0, Math.fround(values[0]!))));
        const x0 = values[1]!, y0 = values[2]!;
        const maximum = Math.hypot(width / 2, height / 2);
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const distance = Math.hypot(Math.trunc((x - x0) * xscale), Math.trunc((y - y0) * yscale)) / maximum;
          const cosine = Math.cos(angle * distance);
          const square = cosine * cosine;
          const attenuation = distance > 1 ? 0 : square * square;
          factors[y * width + x] = backward ? 1 / attenuation : attenuation;
        }
      }
      budget.allocateMemory(width * height * 5);
      const pixels = new Uint8Array(width * height);
      const data = new Uint8Array(width * height * 4);
      const source = native?.pixels ?? frame.data;
      const stride = native ? 1 : 4;
      for (let i = 0; i < pixels.length; i++) {
        if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        const noise = dither ? random / 2 ** 32 : 0;
        if (dither) random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
        const value = Math.fround(source[i * stride]! * factors[i]!) + noise;
        pixels[i] = Math.max(0, Math.min(255, Math.trunc(value)));
        data.fill(pixels[i]!, i * 4, i * 4 + 3);
        data[i * 4 + 3] = frame.data[i * 4 + 3]!;
      }
      output.push({ ...frame, data, native: { ...native, pixels, rgba: data, width, height,
        format: 8, fullRange: 1, colorspace: native?.colorspace ?? 5 } });
    }
    return output;
  } finally {
    budget.releaseMemory(scratch);
  }
}
