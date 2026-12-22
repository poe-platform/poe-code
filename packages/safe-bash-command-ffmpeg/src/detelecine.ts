import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function detelecine(
  frames: MediaVideoFrame[], argument: string, pixelFormat: string | undefined,
  frameDuration: number, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<{ frames: MediaVideoFrame[]; factor: number }> {
  const options = { first_field: "top", pattern: "23", start_frame: "0" };
  for (const [index, part] of (argument ? argument.split(":") : []).entries()) {
    const separator = part.indexOf("=");
    const key = separator < 0 ? ["first_field", "pattern", "start_frame"][index] : part.slice(0, separator).trim();
    if (key !== "first_field" && key !== "pattern" && key !== "start_frame") throw new Error("detelecine: unsupported option");
    options[key] = (separator < 0 ? part : part.slice(separator + 1)).trim();
  }
  const firstField = ["top", "t", "0"].includes(options.first_field) ? 0
    : ["bottom", "b", "1"].includes(options.first_field) ? 1 : -1;
  const startFrame = Number(options.start_frame);
  let fields = 0;
  for (let index = 0; index < options.pattern.length; index++) {
    if (index % 65536 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
    const count = options.pattern.charCodeAt(index) - 48;
    if (count < 0 || count > 9) throw new Error("detelecine: pattern must contain only digits");
    fields += count;
  }
  if (firstField < 0 || !fields || !options.start_frame || !Number.isInteger(startFrame) || startFrame < 0 || startFrame > 13 || startFrame >= fields) {
    throw new Error("detelecine: expected top/bottom field order, a nonzero digit pattern and start_frame within the pattern (0..13)");
  }
  if (pixelFormat !== "gray" && pixelFormat !== "gray8" && pixelFormat !== "yuv444p") throw new Error("detelecine: only 8-bit gray and YUV444P video are supported");
  if (!Number.isFinite(frameDuration) || frameDuration <= 0) throw new Error("detelecine: requires a constant frame rate");
  const factor = fields / (2 * options.pattern.length);
  let position = 0, initial = 0;
  if (startFrame) {
    let consumed = 0;
    while (position < options.pattern.length) {
      if (position % 65536 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      consumed += options.pattern.charCodeAt(position++) - 48;
      if (consumed >= 2 * startFrame) { initial = consumed - 2 * startFrame; break; }
    }
  }
  const output: MediaVideoFrame[] = [];
  let pending: MediaVideoFrame | undefined;
  let skip = 0, retainedBytes = 0;
  const start = (frames[0]?.ptsSeconds ?? 0) * factor;
  try {
    for (const frame of frames) {
      await yieldTurn(signal);
      signal?.throwIfAborted();
      budget.checkCpu();
      if (frame.width !== frames[0]!.width || frame.height !== frames[0]!.height) {
        throw new Error("detelecine: frames must have matching dimensions");
      }
      if (pixelFormat === "yuv444p" && (!frame.native || frame.native.format !== 5 ||
          frame.native.rgba !== frame.data || frame.native.width !== frame.width || frame.native.height !== frame.height ||
          frame.native.pixels.length !== frame.width * frame.height * 3)) {
        throw new Error("detelecine: requires retained YUV444P planes");
      }
      if (skip >= 2) { skip -= 2; continue; }
      if (skip === 1) { pending = frame; skip = 0; continue; }
      let length = initial;
      initial = 0;
      while (!length && position < options.pattern.length) {
        if (position % 65536 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
        length = options.pattern.charCodeAt(position++) - 48;
      }
      if (position === options.pattern.length) position = 0;
      if (!length) continue;

      // A one-field cadence can emit the buffered picture plus the new one.
      if (length === 1 && pending) {
        budget.recordFrame(frame.width, frame.height);
        retainedBytes += 128;
        budget.allocateMemory(128);
        const buffered = { ...frame, data: pending.data,
          ptsSeconds: start + output.length * frameDuration * factor,
          durationSeconds: frame.durationSeconds * factor };
        if (pending.native) buffered.native = pending.native;
        else delete buffered.native;
        output.push(buffered);
        pending = undefined;
        length = 0;
        while (!length && position < options.pattern.length) {
          if (position % 65536 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          length = options.pattern.charCodeAt(position++) - 48;
        }
        if (position === options.pattern.length) position = 0;
      }

      if (pending || length) {
        budget.recordFrame(frame.width, frame.height);
        const bytes = pending ? frame.width * frame.height * 4 : 0;
        const planeBytes = pending && pixelFormat === "yuv444p" ? frame.width * frame.height * 3 : 0;
        retainedBytes += bytes + planeBytes + 128;
        budget.allocateMemory(bytes + planeBytes + 128);
        const combined = { ...frame, ptsSeconds: start + output.length * frameDuration * factor,
          durationSeconds: frame.durationSeconds * factor };
        if (pending) {
          combined.data = new Uint8Array(bytes);
          delete combined.native;
          if (planeBytes) combined.native = { ...frame.native!, pixels: new Uint8Array(planeBytes), rgba: combined.data };
          // Weave the RGBA view and each native plane with the same row owners.
          // Plane-local row parity also handles odd frame heights.
          for (let plane = -1; plane < (planeBytes ? 3 : 0); plane++) {
            const stride = frame.width * (plane < 0 ? 4 : 1);
            const start = plane < 0 ? 0 : plane * frame.width * frame.height;
            const end = start + stride * frame.height;
            const target = plane < 0 ? combined.data : combined.native!.pixels;
            const current = plane < 0 ? frame.data : frame.native!.pixels;
            const previous = plane < 0 ? pending.data : pending.native!.pixels;
            for (let offset = start; offset < end; offset += 65536) {
              await yieldTurn(signal);
              signal?.throwIfAborted();
              budget.checkCpu();
              const chunkEnd = Math.min(offset + 65536, end);
              for (let at = offset; at < chunkEnd;) {
                const row = Math.floor((at - start) / stride), stop = Math.min(start + (row + 1) * stride, chunkEnd);
                const source = row % 2 === firstField ? current : previous;
                target.set(source.subarray(at, stop), at);
                at = stop;
              }
            }
          }
          pending = length <= 2 ? frame : undefined;
          length = Math.max(0, length - 3);
        } else if (length === 1) {
          pending = frame;
          length = 0;
        } else length -= 2;
        output.push(combined);
      }
      skip = length;
    }
    return { frames: output, factor };
  } catch (error) {
    budget.releaseMemory(retainedBytes);
    throw error;
  }
}
