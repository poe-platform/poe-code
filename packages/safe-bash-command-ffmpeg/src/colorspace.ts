import { colorspaceBt601 } from "./colorspace-bt601.js";
import { colorspaceMatrix } from "./colorspace-matrix.js";
import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function colorspace(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<(MediaVideoFrame & { colorRange: string })[]> {
  const options = { ispace: "", space: "", irange: "", range: "", iprimaries: "", primaries: "", itrc: "", trc: "", format: "", fast: "0", iall: "", all: "", dither: "none", wpadapt: "bradford" };
  for (const part of argument.split(":")) {
    const separator = part.indexOf("=");
    const key = part.slice(0, separator).trim();
    if (separator < 0 || !Object.hasOwn(options, key)) throw new Error(`colorspace: unsupported option ${part}`);
    options[key as keyof typeof options] = part.slice(separator + 1).trim();
  }
  for (const prefix of ["i", ""] as const) {
    const preset = options[`${prefix}all`];
    if (!preset) continue;
    if (preset !== "bt709" && preset !== "bt601-6-625" && preset !== "bt470m") throw new Error(`colorspace: unsupported preset ${preset}`);
    options[`${prefix}space`] ||= preset === "bt709" ? "bt709" : preset === "bt470m" ? "smpte170m" : "bt470bg";
    options[`${prefix}primaries`] ||= preset === "bt709" ? "bt709" : preset === "bt470m" ? "bt470m" : "bt470bg";
    options[`${prefix}trc`] ||= preset === "bt709" ? "bt709" : preset === "bt470m" ? "gamma22" : "smpte170m";
    options[`${prefix}range`] ||= "tv";
  }
  if (options.iall === "bt470m" && options.all === "bt709") options.format ||= "yuv444p";
  if (!["bradford", "vonkries", "identity"].includes(options.wpadapt)) {
    throw new Error("colorspace: unsupported white-point adaptation");
  }
  if (!["none", "fsb"].includes(options.dither)) throw new Error("colorspace: dither must be none or fsb");
  if (options.ispace === "bt709" && options.space === "bt470bg" &&
    options.iprimaries === "bt709" && options.primaries === "bt470bg" &&
    options.itrc === "bt709" && options.trc === "smpte170m" &&
    options.irange === "tv" && options.range === "tv" && options.format === "yuv444p" && options.fast === "0") {
    return colorspaceBt601(frames, options.dither === "fsb", budget, signal);
  }
  if (options.dither !== "none") throw new Error("colorspace: fsb requires BT709 to BT601-6-625 conversion");
  if (options.format === "yuv444p" && options.irange === "tv" && options.range === "tv") {
    return colorspaceMatrix(frames, options, budget, signal);
  }
  if ([options.ispace, options.space, options.iprimaries, options.primaries, options.itrc, options.trc]
    .some(value => value !== "bt709") || [options.irange, options.range].some(value => !["tv", "pc", "mpeg", "jpeg"].includes(value)) ||
    !["0", "1"].includes(options.fast)) {
    throw new Error("colorspace: requires explicit BT.709 input and output with tv or pc range");
  }
  const depth = options.format === "yuv444p10" ? 10 : options.format === "yuv444p12" ? 12 : options.format === "yuv444p" ? 8 : 0;
  if (!depth) throw new Error("colorspace: supported output formats are yuv444p, yuv444p10 and yuv444p12");
  const inputFull = ["pc", "jpeg"].includes(options.irange);
  const outputFull = ["pc", "jpeg"].includes(options.range);
  const output: (MediaVideoFrame & { colorRange: string })[] = [];
  let retained = 0;
  try {
    for (const frame of frames) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const { width, height, native } = frame;
      const size = width * height;
      if (!native || ![5, 14].includes(native.format) || native.rgba !== frame.data || native.width !== width || native.height !== height ||
        native.pixels.length !== size * 3) throw new Error("colorspace: requires native 8-bit YUV444P input");
      // Retain output Y/U/V planes and the RGBA view used by downstream filters.
      const bytes = size * (depth === 8 ? 7 : 10);
      retained += bytes;
      budget.allocateMemory(bytes);
      const pixels = new Uint8Array(size * (depth === 8 ? 3 : 6));
      const words = depth === 8 ? undefined : new DataView(pixels.buffer);
      for (let plane = 0; plane < 3; plane++) {
        const inputOffset = plane ? 128 : inputFull ? 0 : 16;
        const outputOffset = (plane ? 128 : outputFull ? 0 : 16) * 2 ** (depth - 8);
        const inputSpan = inputFull ? 255 : plane ? 224 : 219;
        const outputSpan = (outputFull ? 255 : plane ? 224 : 219) * 2 ** (depth - 8);
        // Direct YUV conversion rounds 14-bit coefficients, then samples half-up.
        const coefficient = Math.round(16384 * outputSpan / inputSpan);
        for (let sample = plane * size; sample < (plane + 1) * size; sample++) {
          if (sample % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          const value = Math.max(0, Math.min(2 ** depth - 1,
            Math.floor(((native.pixels[sample]! - inputOffset) * coefficient + 8192) / 16384) + outputOffset));
          if (words) words.setUint16(sample * 2, value, true);
          else pixels[sample] = value;
        }
      }
      const converted = { ...native, pixels, format: depth === 8 ? 5 : depth === 10 ? 68 : 131,
        colorspace: 1, fullRange: outputFull ? 1 : 0 };
      const scratch = size * 10 + 128;
      let data: Uint8Array;
      try {
        budget.allocateMemory(scratch);
        data = scaleVideoPicture({ ...frame, native: converted }, width, height)!;
        signal?.throwIfAborted(); budget.checkCpu();
      } finally { budget.releaseMemory(scratch); }
      output.push({ ...frame, data, colorRange: outputFull ? "pc" : "tv", native: { ...converted, rgba: data } });
    }
    retained = 0;
    return output;
  } finally { budget.releaseMemory(retained); }
}
