import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { measureTape } from "./ssim360-tape.js";
import { heatmapRows } from "./ssim360-heatmap.js";

export async function ssim360(
  main: MediaVideoFrame[], reference: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal,
  writeReport?: (file: string, text: string) => Promise<void>, writeLog?: (text: string) => Promise<void>
): Promise<MediaVideoFrame[]> {
  let frameSkipRatio = 0, measured = 0;
  let file: string | undefined, tape = false, chroma = true, nearest = false;
  let heatmapText: string | undefined, heatmapWidth = 32, heatmapHeight = 16;
  for (const [index, option] of (argument ? argument.split(":") : []).entries()) {
    const separator = option.indexOf("=");
    const key = separator < 0 && index === 0 ? "stats_file" : option.slice(0, separator);
    const value = separator < 0 ? option : option.slice(separator + 1);
    if (key === "stats_file" || key === "f") {
      if (!value) throw new Error("ssim360: stats_file must not be empty");
      file = value;
    } else if (key === "use_tape" || key === "compute_chroma") {
      if (value !== "0" && value !== "1") throw new Error(`ssim360: invalid ${key}`);
      if (key === "use_tape") tape = value === "1";
      else chroma = value === "1";
    } else if (key === "frame_skip_ratio") {
      frameSkipRatio = Number(value);
      if (!value.trim() || !Number.isInteger(frameSkipRatio) || frameSkipRatio < 0 || frameSkipRatio > 1000000) {
        throw new Error("ssim360: frame_skip_ratio must be an integer between 0 and 1000000");
      }
    } else if (key === "ts_sync_mode") {
      if (!["default", "nearest", "0", "1"].includes(value)) throw new Error("ssim360: unsupported ts_sync_mode");
      nearest = value === "nearest" || value === "1";
    } else if (key === "heatmap_str") {
      heatmapText = value;
    } else if (key === "default_heatmap_width" || key === "default_heatmap_height") {
      const dimension = Number(value);
      if (!Number.isInteger(dimension) || dimension < 1 || dimension > 4096) throw new Error(`ssim360: invalid ${key}`);
      if (key === "default_heatmap_width") heatmapWidth = dimension;
      else heatmapHeight = dimension;
    } else if (key === "ref_projection" || key === "main_projection") {
      if (!["e", "equirect", "4"].includes(value)) throw new Error("ssim360: requires equirectangular projections");
    } else if (key === "ref_stereo" || key === "main_stereo") {
      if (value !== "mono" && value !== "2") throw new Error("ssim360: requires mono inputs");
    } else throw new Error("ssim360: options are not supported");
  }
  if (!tape && main.length !== reference.length) throw new Error("ssim360: inputs must have matching frame counts");
  const rows: string[] = [];
  const heatmaps = tape && heatmapText !== undefined ? heatmapRows(heatmapText, heatmapWidth, heatmapHeight, budget, signal) : undefined;
  let retainedBytes = 0, outputBytes = 0, referenceIndex = -1;
  try {
    for (const [index, frame] of main.entries()) {
      await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted();
      // SSIM360 is driven only by main timestamps, including when the reference
      // outlasts main EOF. Advance monotonically; equal distances keep the earlier frame.
      if (tape) {
        while (reference[referenceIndex + 1]) {
          const next = reference[referenceIndex + 1]!, previous = reference[referenceIndex];
          if (next.ptsSeconds > frame.ptsSeconds + 1e-9 && !(nearest && previous &&
              next.ptsSeconds - frame.ptsSeconds < frame.ptsSeconds - previous.ptsSeconds - 1e-9)) break;
          referenceIndex++;
          if ((referenceIndex + 1) % 4096 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
        }
      }
      const other = reference[tape ? referenceIndex : index];
      if (!other) continue;
      // Keep the main frame and its timing; skip only sample work and reporting.
      if (index % (frameSkipRatio + 1)) continue;
      measured++;
      if (frame.width !== other.width || frame.height !== other.height) {
        throw new Error("ssim360: inputs must have matching dimensions");
      }
      if (!tape && (Math.abs(frame.ptsSeconds - other.ptsSeconds) > 1e-9 ||
          Math.abs(frame.durationSeconds - other.durationSeconds) > 1e-9)) {
        throw new Error("ssim360: inputs must have matching timestamps and frame durations");
      }
      const yuv = frame.native?.format === 5;
      if ([frame, other].some(input => !input.native || input.native.format !== (yuv ? 5 : 8) ||
          input.native.rgba !== input.data || input.native.width !== input.width || input.native.height !== input.height ||
          input.native.pixels.length !== input.width * input.height * (yuv ? 3 : 1))) {
        throw new Error("ssim360: requires matching native 8-bit grayscale or YUV444P inputs");
      }
      if (tape) {
        if (!yuv) throw new Error("ssim360: tape requires native 8-bit YUV444P inputs");
        retainedBytes += 32;
        budget.allocateMemory(32);
        const scores = new Float64Array(4);
        if (file !== undefined) {
          // Admit row storage, array slot, joined UTF-16 report and UTF-8 output.
          retainedBytes += 1024;
          budget.allocateMemory(1024);
        }
        const heatmap = await heatmaps?.next();
        await measureTape(frame, other, scores, chroma, budget, signal, heatmap?.value, heatmapWidth, heatmapHeight);
        if (file !== undefined) {
          const all = scores[3]!;
          const db = all === 1 ? "inf" : (10 * Math.log10(1 / (1 - all))).toFixed(6);
          const color = chroma ? ` U:${scores[1]!.toFixed(6)} V:${scores[2]!.toFixed(6)}` : "";
          const row = `n:${measured} Y:${scores[0]!.toFixed(6)}${color} All:${all.toFixed(6)} (${db})\n`;
          outputBytes += row.length;
          budget.checkOutputBytes(outputBytes);
          rows.push(row);
        }
        budget.releaseMemory(32);
        retainedBytes -= 32;
        continue;
      }
      // Equal equirectangular formats use the non-tape path, which leaves stats empty.
      if (yuv) continue;
      const pixels = frame.native!.pixels;
      const target = other.native!.pixels;
      let nonconstant = false;
      for (let offset = 0; offset < pixels.length; offset++) {
        if (offset % 4096 === 0) { await yieldTurn(signal); budget.checkCpu(); signal?.throwIfAborted(); }
        if (pixels[offset] !== target[offset]) throw new Error("ssim360: only identical grayscale inputs are supported");
        if (pixels[offset] !== pixels[0]) nonconstant = true;
      }
      if (!nonconstant) throw new Error("ssim360: only nonconstant grayscale inputs are supported");
    }
    // Validate unused input rows too, without retaining a map for every frame.
    if (heatmaps) for await (const ignored of heatmaps) { /* Parsing validates each remaining row. */ }
    signal?.throwIfAborted();
    if (file !== undefined) await writeReport?.(file, rows.join(""));
    if (main[0]?.native?.format === 8) await writeLog?.("[Parsed_ssim360_0] SSIM360 Y:1.000000 All:1.000000\n");
    return main;
  } finally {
    await heatmaps?.return(undefined);
    budget.releaseMemory(retainedBytes);
  }
}
