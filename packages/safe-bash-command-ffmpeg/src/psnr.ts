import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterBoolean } from "./filter-boolean.js";

export async function psnr(
  main: MediaVideoFrame[], reference: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker,
  writeReport: (file: string, text: string) => Promise<void>, signal?: AbortSignal
): Promise<MediaVideoFrame[]> {
  let file: string | undefined;
  let shortest = false, endall = false;
  let version = 1;
  let outputMax = false;
  let pass = false, repeatLast = true, nearest = false;
  for (const [index, option] of (argument ? argument.split(":") : []).entries()) {
    const separator = option.indexOf("=");
    const key = separator < 0 && index === 0 ? "stats_file" : option.slice(0, separator);
    const value = separator < 0 ? option : option.slice(separator + 1);
    if (key === "stats_file" || key === "f") {
      file = value;
      if (!file) throw new Error("psnr: stats_file must not be empty");
    } else if (key === "stats_version") {
      version = Number(value);
      if (version !== 1 && version !== 2) throw new Error("psnr: stats_version must be 1 or 2");
    } else if (key === "output_max") {
      outputMax = parseFilterBoolean(value, "psnr: invalid output_max");
    } else if (key === "shortest") {
      shortest = parseFilterBoolean(value, "psnr: invalid shortest");
    } else if (key === "repeatlast") {
      repeatLast = parseFilterBoolean(value, "psnr: invalid repeatlast");
    } else if (key === "ts_sync_mode") {
      if (value !== "default" && value !== "nearest") throw new Error("psnr: unsupported ts_sync_mode");
      nearest = value === "nearest";
    } else if (key === "eof_action") {
      if (value !== "repeat" && value !== "endall" && value !== "pass") throw new Error("psnr: unsupported eof_action");
      pass = value === "pass";
      endall = value === "endall";
    } else throw new Error("psnr: unsupported option");
  }
  if (outputMax && version !== 2) throw new Error("psnr: output_max requires stats_version=2");
  pass ||= !repeatLast;
  const stop = shortest || endall;
  const lastReferencePts = reference.at(-1)?.ptsSeconds ?? -Infinity;
  const rows: string[] = [];
  let retainedBytes = 0, outputBytes = 0, frameBytes = 0;
  let output = main, count = 0, measured = 0, referenceIndex = -1;
  try {
    retainedBytes += 24;
    budget.allocateMemory(24);
    const mse = [0, 0, 0];
    for (let index = 0; index < main.length || !stop && !pass && referenceIndex + 1 < reference.length; index++) {
      const frame = main[index] ?? main.at(-1);
      if (!frame) break;
      // Main timestamps drive comparisons until main EOF; remaining reference
      // timestamps then drive repetitions of the final main picture.
      const timing = main[index] ?? reference[referenceIndex + 1]!;
      if (stop && timing.ptsSeconds > lastReferencePts + 1e-9) break;
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      while (reference[referenceIndex + 1]) {
        const next = reference[referenceIndex + 1]!;
        const previous = reference[referenceIndex];
        // Strictly closer selects the next picture; midpoint ties keep the earlier one.
        if (next.ptsSeconds > timing.ptsSeconds + 1e-9 && !(nearest && previous &&
            next.ptsSeconds - timing.ptsSeconds < timing.ptsSeconds - previous.ptsSeconds - 1e-9)) break;
        referenceIndex++;
        if (referenceIndex % 4096 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      }
      if (index >= main.length) {
        budget.recordFrame(frame.width, frame.height);
        if (output === main) {
          frameBytes += main.length * 8;
          retainedBytes += main.length * 8;
          budget.allocateMemory(main.length * 8);
          output = main.slice();
        }
        // Retain only a frame header and array entry; the decoded pixels stay shared.
        frameBytes += 136;
        retainedBytes += 136;
        budget.allocateMemory(136);
        output.push({ ...frame, ptsSeconds: timing.ptsSeconds });
      }
      count++;
      const other = pass && timing.ptsSeconds > lastReferencePts + 1e-9 ? undefined : reference[referenceIndex];
      if (!other) continue;
      const size = frame.width * frame.height;
      if (frame.width !== other.width || frame.height !== other.height) {
        throw new Error("psnr: inputs must have matching dimensions");
      }
      if ([frame, other].some(input => !input.native || input.native.format !== 5 ||
          input.native.rgba !== input.data || input.native.width !== input.width || input.native.height !== input.height ||
          input.native.pixels.length !== size * 3)) {
        throw new Error("psnr: requires native 8-bit YUV444P inputs");
      }
      // Decode already accounts for retained input frames. Compare their native planes
      // directly, without allocating pixel copies or frame-sized scratch buffers.
      for (let plane = 0; plane < 3; plane++) {
        let squares = 0;
        for (let offset = 0; offset < size; offset++) {
          if (offset % 4096 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
          const at = plane * size + offset;
          const difference = frame.native!.pixels[at]! - other.native!.pixels[at]!;
          squares += difference * difference;
        }
        mse[plane] = squares / size;
      }
      if (file !== undefined) {
        if (version === 2 && measured === 0) {
          retainedBytes += 1024;
          budget.allocateMemory(1024);
          const header = "psnr_log_version:2 fields:n,mse_avg,mse_y,mse_u,mse_v,psnr_avg,psnr_y,psnr_u,psnr_v" +
            (outputMax ? ",max_avg,max_y,max_u,max_v" : "") + "\n";
          outputBytes += header.length;
          budget.checkOutputBytes(outputBytes);
          rows.push(header);
        }
        // Each ASCII row is below 300 bytes, including the frame number and peaks. Reserve
        // its UTF-16 string, array entry, joined report and UTF-8 output before allocation.
        retainedBytes += 1536;
        budget.allocateMemory(1536);
        const average = (mse[0]! + mse[1]! + mse[2]!) / 3;
        const score = (error: number) => error === 0 ? "inf" : (10 * Math.log10(255 ** 2 / error)).toFixed(2);
        const row = `n:${++measured} mse_avg:${average.toFixed(2)} mse_y:${mse[0]!.toFixed(2)} mse_u:${mse[1]!.toFixed(2)} mse_v:${mse[2]!.toFixed(2)} ` +
          `psnr_avg:${score(average)} psnr_y:${score(mse[0]!)} psnr_u:${score(mse[1]!)} psnr_v:${score(mse[2]!)} ` +
          (outputMax ? "max_avg:255 max_y:255 max_u:255 max_v:255 " : "") + "\n";
        outputBytes += row.length;
        budget.checkOutputBytes(outputBytes);
        rows.push(row);
      }
    }
    signal?.throwIfAborted();
    // The decoded pixels are already retained by the input tracks; only the
    // shortened array of references needs a new reservation.
    if (count < main.length) {
      frameBytes += count * 8;
      retainedBytes += count * 8;
      budget.allocateMemory(count * 8);
      output = main.slice(0, count);
    }
    if (file !== undefined) await writeReport(file, rows.join(""));
    retainedBytes -= frameBytes;
    return output;
  } finally { budget.releaseMemory(retainedBytes); }
}
