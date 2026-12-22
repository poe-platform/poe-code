import { scaleVideoPicture, type MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { validateWeaveGenericOption } from "./weave-generic-option.js";

export async function interlace(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  const options = { scan: "tff", lowpass: "linear" };
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["scan", "lowpass"][index] : part.slice(0, separator).trim();
    const value = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key && ["threads", "thread_type", "extra_hw_frames"].includes(key)) {
      validateWeaveGenericOption(key, value, "interlace");
    } else if (key === "scan" || key === "lowpass") options[key] = value;
    else throw new Error(`interlace: unsupported option ${key ?? part}`);
  }
  const scan = parseFilterExpression(options.scan, "interlace", { tff: 0, bff: 1 });
  if (!Number.isFinite(scan) || scan < 0 || scan > 1) throw new Error("interlace: scan must be tff or bff");
  const lowpass = parseFilterExpression(options.lowpass, "interlace", { off: 0, linear: 1, complex: 2 });
  if (lowpass !== 0 && lowpass !== 1) throw new Error("interlace: lowpass must be off or linear");
  if (pixelFormat !== "gray" && pixelFormat !== "yuv444p") throw new Error("interlace: only gray and yuv444p video are supported");
  const planar = pixelFormat === "yuv444p";
  const topFieldFirst = scan <= 0.5;
  const output: MediaVideoFrame[] = [];
  let retainedBytes = 0, scratchBytes = 0;
  try {
    for (let index = 0; index + 1 < frames.length; index += 2) {
      signal?.throwIfAborted();
      const first = frames[index]!, second = frames[index + 1]!;
      if (first.width !== second.width || first.height !== second.height) {
        throw new Error("interlace: adjacent frames must have matching dimensions");
      }
      budget.recordFrame(first.width, first.height);
      const native = first.native;
      if (planar && ![first, second].every(frame => frame.native?.format === 5 &&
          frame.native.rgba === frame.data && frame.native.width === frame.width && frame.native.height === frame.height &&
          frame.native.pixels.length === frame.width * frame.height * 3 &&
          frame.native.colorspace === native?.colorspace && frame.native.fullRange === native?.fullRange)) {
        throw new Error("interlace: yuv444p requires matching current native planes");
      }
      const area = first.width * first.height;
      const bytes = area * (planar ? 3 : 4);
      const outputBytes = area * (planar ? 7 : 4) + 128;
      // The native renderer copies the input planes and RGBA output, with padding.
      scratchBytes = planar ? area * 7 + 128 : 0;
      retainedBytes += outputBytes;
      budget.allocateMemory(outputBytes + scratchBytes);
      const pixels = new Uint8Array(bytes);
      const stride = first.width * (planar ? 1 : 4);
      for (let offset = 0; offset < bytes; offset += 65536) {
        await yieldTurn(signal);
        signal?.throwIfAborted();
        budget.checkCpu();
        const end = Math.min(offset + 65536, bytes);
        for (let start = offset; start < end;) {
          const row = Math.floor(start / stride) % first.height;
          const stop = Math.min(start + stride - start % stride, end);
          const frame = (row % 2 === 0) === topFieldFirst ? first : second;
          const source = planar ? frame.native!.pixels : frame.data;
          if (lowpass === 0) pixels.set(source.subarray(start, stop), start);
          else {
            // Repeat each field's first/last row at its boundary, then round
            // the vertical [1, 2, 1] filter exactly as FFmpeg's linear kernel.
            const above = row < 2 ? 0 : -stride;
            const below = row >= first.height - 2 ? 0 : stride;
            for (let i = start; i < stop; i++) {
              pixels[i] = (source[i + above]! + 2 * source[i]! + source[i + below]! + 1) >> 2;
            }
          }
          start = stop;
        }
      }
      const combined = { ...first, durationSeconds: first.durationSeconds + second.durationSeconds,
        interlaced: true, topFieldFirst };
      if (planar) {
        signal?.throwIfAborted();
        budget.checkCpu();
        combined.native = { ...native!, pixels };
        combined.data = scaleVideoPicture(combined, first.width, first.height)!;
        combined.native = { ...combined.native, rgba: combined.data };
      } else {
        combined.data = pixels;
        // Source native planes no longer describe the combined picture.
        delete combined.native;
      }
      budget.releaseMemory(scratchBytes);
      scratchBytes = 0;
      output.push(combined);
    }
    return output;
  } catch (error) {
    budget.releaseMemory(retainedBytes + scratchBytes);
    throw error;
  }
}
