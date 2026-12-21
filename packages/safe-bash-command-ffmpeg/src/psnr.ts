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
  let repeat = false, pass = false, repeatLast = true;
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
    } else if (key === "eof_action") {
      if (value !== "repeat" && value !== "endall" && value !== "pass") throw new Error("psnr: unsupported eof_action");
      repeat = value === "repeat";
      pass = value === "pass";
      endall = value === "endall";
    } else throw new Error("psnr: unsupported option");
  }
  if (outputMax && version !== 2) throw new Error("psnr: output_max requires stats_version=2");
  pass ||= !repeatLast;
  if (!shortest && !endall && !pass && main.length !== reference.length && (!repeat || reference.length === 0)) {
    throw new Error("psnr: inputs must have matching frame counts");
  }
  const count = shortest || endall ? Math.min(main.length, reference.length) : main.length;
  const rows: string[] = [];
  let retainedBytes = 0, outputBytes = 0;
  try {
    retainedBytes += 24;
    budget.allocateMemory(24);
    const mse = [0, 0, 0];
    if (file !== undefined && version === 2 && count > 0 && reference.length > 0) {
      retainedBytes += 1024;
      budget.allocateMemory(1024);
      const header = "psnr_log_version:2 fields:n,mse_avg,mse_y,mse_u,mse_v,psnr_avg,psnr_y,psnr_u,psnr_v" +
        (outputMax ? ",max_avg,max_y,max_u,max_v" : "") + "\n";
      outputBytes += header.length;
      budget.checkOutputBytes(outputBytes);
      rows.push(header);
    }
    for (let index = 0; index < count; index++) {
      const frame = main[index]!;
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      if (pass && index >= reference.length) continue;
      const other = reference[Math.min(index, reference.length - 1)]!;
      const size = frame.width * frame.height;
      if (frame.width !== other.width || frame.height !== other.height) {
        throw new Error("psnr: inputs must have matching dimensions");
      }
      if ((index < reference.length && Math.abs(frame.ptsSeconds - other.ptsSeconds) > 1e-9) ||
          Math.abs(frame.durationSeconds - other.durationSeconds) > 1e-9) {
        throw new Error("psnr: inputs must have matching timestamps and frame durations");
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
        // Each ASCII row is below 300 bytes, including the frame number and peaks. Reserve
        // its UTF-16 string, array entry, joined report and UTF-8 output before allocation.
        retainedBytes += 1536;
        budget.allocateMemory(1536);
        const average = (mse[0]! + mse[1]! + mse[2]!) / 3;
        const score = (error: number) => error === 0 ? "inf" : (10 * Math.log10(255 ** 2 / error)).toFixed(2);
        const row = `n:${index + 1} mse_avg:${average.toFixed(2)} mse_y:${mse[0]!.toFixed(2)} mse_u:${mse[1]!.toFixed(2)} mse_v:${mse[2]!.toFixed(2)} ` +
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
    const frameBytes = count < main.length ? count * 8 : 0;
    retainedBytes += frameBytes;
    budget.allocateMemory(frameBytes);
    const output = count < main.length ? main.slice(0, count) : main;
    if (file !== undefined) await writeReport(file, rows.join(""));
    retainedBytes -= frameBytes;
    return output;
  } finally { budget.releaseMemory(retainedBytes); }
}
