import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpression } from "./filter-expression.js";
import { validateWeaveGenericOption } from "./weave-generic-option.js";

export async function bwdif(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<{ frames: MediaVideoFrame[]; frameRateFactor: number }> {
  const options = { mode: "send_field", parity: "auto", deint: "all" };
  const parts = argument ? argument.split(":") : [];
  if (parts.at(-1) === "") parts.pop();
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["mode", "parity", "deint"][index] : part.slice(0, separator).trim();
    const value = (separator < 0 ? part : part.slice(separator + 1)).trim();
    if (key === "threads" || key === "thread_type" || key === "extra_hw_frames") {
      validateWeaveGenericOption(key, value, "bwdif");
    } else if (key === "mode" || key === "parity" || key === "deint") options[key] = value;
    else throw new Error(`bwdif: unsupported option ${key ?? part}`);
  }
  const mode = parseFilterExpression(options.mode, "bwdif", { send_frame: 0, send_field: 1 });
  if (mode !== 0 && mode !== 1) throw new Error("bwdif: mode must be send_frame or send_field");
  const parity = parseFilterExpression(options.parity, "bwdif", { auto: -1, tff: 0, bff: 1 });
  if (!Number.isInteger(parity) || parity < -1 || parity > 1) throw new Error("bwdif: parity must be auto, tff or bff");
  const deint = parseFilterExpression(options.deint, "bwdif", { all: 0, interlaced: 1 });
  if (deint !== 0 && deint !== 1) throw new Error("bwdif: deint must be all or interlaced");
  if (pixelFormat !== "gray") throw new Error("bwdif: only 8-bit gray video is supported");

  const output: MediaVideoFrame[] = [];
  let retainedBytes = 0, work = 0;
  try {
    for (const [index, frame] of frames.entries()) {
      if (index > 0 && index % 1024 === 0) await yieldTurn(signal);
      signal?.throwIfAborted();
      budget.checkCpu();
      const { width, height } = frame;
      if (width < 3 || height < 4) throw new Error("bwdif: requires at least 3 columns and 4 rows");
      const previous = frames[Math.max(0, index - 1)]!, next = frames[Math.min(frames.length - 1, index + 1)]!;
      if (previous.width !== width || previous.height !== height || next.width !== width || next.height !== height) {
        throw new Error("bwdif: adjacent frames must have matching dimensions");
      }
      const metadata = frame as MediaVideoFrame & { interlaced?: boolean; topFieldFirst?: boolean };
      if (deint && !metadata.interlaced) { output.push(frame); continue; }
      const firstField = parity === -1 ? (metadata.interlaced && !metadata.topFieldFirst ? 1 : 0) : parity;
      // Read retained planes directly, falling back to current RGBA after an upstream edit.
      const sources = [previous, frame, next].map(source => {
        const native = source.native;
        return native?.rgba === source.data && native.width === width && native.height === height && native.format === 8
          ? { pixels: native.pixels, stride: 1 } : { pixels: source.data, stride: 4 };
      });
      const sample = (source: number, x: number, y: number): number => sources[source]!.pixels[(y * width + x) * sources[source]!.stride]!;
      for (let fieldIndex = 0; fieldIndex <= mode; fieldIndex++) {
        signal?.throwIfAborted();
        budget.checkCpu();
        const field = firstField ^ fieldIndex;
        budget.recordFrame(width, height);
        const bytes = width * height * 5 + 128;
        retainedBytes += bytes;
        budget.allocateMemory(bytes);
        const pixels = new Uint8Array(width * height), data = new Uint8Array(width * height * 4);
        // The first field at startup and the second field at EOF lack a temporal neighbor.
        const spatialOnly = (index === 0 && frames.length > 1 && fieldIndex === 0)
          || (index === frames.length - 1 && fieldIndex === 1);
        for (let y = 0; y < height; y++) {
          const above = y > 0 ? y - 1 : y + 1, below = y + 1 < height ? y + 1 : y - 1;
          const above3 = y > 2 ? y - 3 : y + 1, below3 = y + 3 < height ? y + 3 : y - 1;
          for (let x = 0; x < width; x++) {
            if (++work % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
            let value = sample(1, x, y);
            if (y % 2 !== field) {
              const c = sample(1, x, above), e = sample(1, x, below);
              // Weston three-field coefficients, scaled by 8192 to match FFmpeg 7.0.2.
              const spatial = (5077 * (c + e) - 981 * (sample(1, x, above3) + sample(1, x, below3))) >> 13;
              if (spatialOnly) value = spatial;
              else {
                const temporal = Math.abs(sample(fieldIndex, x, y) - sample(fieldIndex + 1, x, y));
                const center = (sample(fieldIndex, x, y) + sample(fieldIndex + 1, x, y)) >> 1;
                let difference = Math.max(temporal >> 1,
                  (Math.abs(sample(0, x, above) - c) + Math.abs(sample(0, x, below) - e)) >> 1,
                  (Math.abs(sample(2, x, above) - c) + Math.abs(sample(2, x, below) - e)) >> 1);
                value = center;
                if (difference) {
                  if (y >= 2 && y + 3 <= height) {
                    const b = ((sample(fieldIndex, x, y - 2) + sample(fieldIndex + 1, x, y - 2)) >> 1) - c;
                    const f = ((sample(fieldIndex, x, y + 2) + sample(fieldIndex + 1, x, y + 2)) >> 1) - e;
                    difference = Math.max(difference, Math.min(center - e, center - c, Math.max(b, f)),
                      -Math.max(center - e, center - c, Math.min(b, f)));
                  }
                  if (y < 4 || y + 5 > height) value = (c + e) >> 1;
                  else if (Math.abs(c - e) > temporal) {
                    const high = 5570 * (sample(fieldIndex, x, y) + sample(fieldIndex + 1, x, y))
                      - 3801 * (sample(fieldIndex, x, y - 2) + sample(fieldIndex + 1, x, y - 2) + sample(fieldIndex, x, y + 2) + sample(fieldIndex + 1, x, y + 2))
                      + 1016 * (sample(fieldIndex, x, y - 4) + sample(fieldIndex + 1, x, y - 4) + sample(fieldIndex, x, y + 4) + sample(fieldIndex + 1, x, y + 4));
                    value = ((high >> 2) + 4309 * (c + e) - 213 * (sample(1, x, above3) + sample(1, x, below3))) >> 13;
                  } else value = spatial;
                  value = Math.max(center - difference, Math.min(center + difference, value));
                }
              }
            }
            value = Math.max(0, Math.min(255, value));
            const offset = y * width + x;
            pixels[offset] = value;
            data[offset * 4] = data[offset * 4 + 1] = data[offset * 4 + 2] = value;
            data[offset * 4 + 3] = 255;
          }
        }
        const filtered = { ...frame, data, interlaced: false,
          ptsSeconds: fieldIndex === 0 ? frame.ptsSeconds
            : index + 1 < frames.length ? (frame.ptsSeconds + next.ptsSeconds) / 2
              : frame.ptsSeconds + (frame.ptsSeconds - previous.ptsSeconds) / 2,
          durationSeconds: frame.durationSeconds / (mode + 1),
          native: { pixels, rgba: data, width, height, format: 8, colorspace: 5, fullRange: 1 } };
        output.push(filtered);
      }
    }
    return { frames: output, frameRateFactor: mode + 1 };
  } catch (error) {
    budget.releaseMemory(retainedBytes);
    throw error;
  }
}
