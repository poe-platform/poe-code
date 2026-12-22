import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { compileFilterExpressionSteps } from "./filter-expression-syntax.js";
import { parseFilterExpressionSteps } from "./filter-expression.js";

export function createGeq(argument: string, pixelFormat: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal, threads = 1) {
  const rgb = pixelFormat === "gbrap";
  const yuva = pixelFormat === "yuva444p";
  const subsampled = pixelFormat === "yuv420p";
  const yuv = yuva || subsampled;
  const expressions: (string | undefined)[] = rgb || yuva ? [undefined, undefined, undefined, "255"] : subsampled ? [undefined, undefined, undefined] : [undefined];
  let nearest = false;
  for (const [index, option] of argument.split(":").entries()) {
    const separator = option.indexOf("=");
    const key = separator < 0 && index === 0 ? "lum" : option.slice(0, separator);
    const value = separator < 0 ? option : option.slice(separator + 1);
    if (key === "interpolation" || key === "i") {
      if (!["nearest", "n", "0", "bilinear", "b", "1"].includes(value)) throw new Error("geq: invalid interpolation");
      nearest = ["nearest", "n", "0"].includes(value);
      continue;
    }
    const plane = (rgb ? [["g", "green_expr"], ["b", "blue_expr"], ["r", "red_expr"], ["a", "alpha_expr"]]
      : yuv ? [["lum", "lum_expr"], ["cb", "cb_expr"], ["cr", "cr_expr"], ...(yuva ? [["a", "alpha_expr"]] : [])]
      : [["lum", "lum_expr"]]).findIndex(keys => keys.includes(key));
    if (plane < 0) throw new Error(`geq: unsupported option ${key}`);
    expressions[plane] = value;
  }
  if (yuv) {
    expressions[1] ??= expressions[2] ?? expressions[0];
    expressions[2] ??= expressions[1];
  }
  if (expressions.some(expression => !expression)) {
    throw new Error(rgb ? "geq: green, blue and red expressions are required" : "geq: a luminance expression is required");
  }
  if (!rgb && !yuv && !["gray", "gray8", "gray16le", "gray16be"].includes(pixelFormat ?? "")) {
    throw new Error("geq: requires yuv420p, yuva444p, gbrap or 8-bit or 16-bit grayscale input");
  }
  return async (frame: MediaVideoFrame, n: number): Promise<MediaVideoFrame> => {
    signal?.throwIfAborted();
    budget.checkCpu();
    const { width, height } = frame;
    const native = !rgb && frame.native?.rgba === frame.data && frame.native.width === width && frame.native.height === height &&
      (yuv ? frame.native.format === (subsampled ? 0 : 79) : [8, 29, 30].includes(frame.native.format)) ? frame.native : undefined;
    if (!native && (pixelFormat === "gray16le" || pixelFormat === "gray16be")) {
      throw new Error("geq: requires retained 16-bit grayscale samples");
    }
    if (yuv && !native) throw new Error(`geq: requires retained ${pixelFormat} samples`);
    const highDepth = native && [29, 30].includes(native.format);
    const source = highDepth ? new DataView(native.pixels.buffer, native.pixels.byteOffset, native.pixels.byteLength) : undefined;
    let channel = 0;
    let planeWidth = width, planeHeight = height, planeOffset = 0;
    const read = (x: number, y: number): number => source ? source.getUint16((y * width + x) * 2, native!.format === 30)
      : native ? native.pixels[planeOffset + y * planeWidth + x]! : frame.data[(y * width + x) * 4 + channel]!;
    const lookup = (_input: number, _plane: number, x: number, y: number): number => {
      if (nearest) return read(Math.trunc(Math.max(0, Math.min(planeWidth - 1, x))),
        Math.trunc(Math.max(0, Math.min(planeHeight - 1, y))));
      // Native bilinear lookup clips coordinates before computing the fractions.
      x = Math.max(0, Math.min(planeWidth - 2, x));
      y = Math.max(0, Math.min(planeHeight - 2, y));
      const left = Math.floor(x), top = Math.floor(y);
      const right = Math.min(left + 1, planeWidth - 1), bottom = Math.min(top + 1, planeHeight - 1);
      const dx = x - left, dy = y - top;
      return (1 - dy) * ((1 - dx) * read(left, top) + dx * read(right, top)) +
        dy * ((1 - dx) * read(left, bottom) + dx * read(right, bottom));
    };
    budget.recordFrame(width, height);
    const bytes = frame.data.byteLength + (native?.pixels.byteLength ?? 0);
    budget.allocateMemory(bytes + 80);
    let retained = false;
    try {
      const registers = new Float64Array(10);
      let data = yuv ? frame.data : new Uint8Array(frame.data.length);
      const pixels = native ? new Uint8Array(native.pixels.length) : undefined;
      const samples = highDepth && pixels ? new DataView(pixels.buffer) : undefined;
      const variables = { X: 0, Y: 0, W: width, H: height, N: n, T: frame.ptsSeconds, SW: 1, SH: 1 };
      for (let plane = 0; plane < expressions.length; plane++) {
        // GBRAP plane order differs from the retained RGBA pixel order.
        channel = rgb ? [1, 2, 0, 3][plane]! : plane;
        planeWidth = subsampled && plane > 0 ? Math.ceil(width / 2) : width;
        planeHeight = subsampled && plane > 0 ? Math.ceil(height / 2) : height;
        variables.W = planeWidth;
        variables.H = planeHeight;
        variables.SW = planeWidth / width;
        variables.SH = planeHeight / height;
        const compilation = compileFilterExpressionSteps(expressions[plane]!, "geq");
        let parsed = compilation.next();
        while (!parsed.done) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          parsed = compilation.next();
        }
        // FFmpeg caps geq at 32 jobs and never assigns an empty row slice.
        // Sequential execution reuses one charged register bank for every slice.
        const slices = Math.min(planeHeight, 32, threads || 1);
        let slice = 0;
        let sliceEnd = 0;
        for (let i = 0; i < planeWidth * planeHeight; i++) {
          if (i === sliceEnd) {
            registers.fill(0);
            sliceEnd = Math.floor(planeHeight * ++slice / slices) * planeWidth;
          }
          if (i % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          variables.X = i % planeWidth;
          variables.Y = Math.floor(i / planeWidth);
          const work = parseFilterExpressionSteps(parsed.value, "geq", variables, undefined, registers,
            undefined, undefined, undefined, lookup, budget);
          let step = work.next();
          while (!step.done) {
            await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
            step = work.next();
          }
          // Native integer planes truncate and retain the low sample bits.
          const value = Math.trunc(step.value) & (highDepth ? 65535 : 255);
          if (yuv) pixels![planeOffset + i] = value;
          else if (rgb) data[i * 4 + channel] = value;
          else {
            const preview = highDepth ? value >> 8 : value;
            data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = preview;
            data[i * 4 + 3] = 255;
            if (samples) samples.setUint16(i * 2, value, native!.format === 30);
            else if (pixels) pixels[i] = value;
          }
        }
        if (yuv) planeOffset += planeWidth * planeHeight;
      }
      if (yuv) data = scaleVideoPicture({ ...frame, native: { ...native!, pixels: pixels! } }, width, height)!;
      retained = true;
      if (native && pixels) return { ...frame, data, native: { ...native, pixels, rgba: data } };
      const { native: ignoredNative, ...output } = frame;
      return { ...output, data };
    } finally {
      budget.releaseMemory(80 + (retained ? 0 : bytes));
    }
  };
}
