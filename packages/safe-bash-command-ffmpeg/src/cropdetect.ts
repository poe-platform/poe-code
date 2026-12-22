import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

type CropFrame = MediaVideoFrame & { filterMetadata?: Record<string, string> };

export async function* cropdetect(
  frames: Iterable<CropFrame> | AsyncIterable<CropFrame>, argument: string,
  budget: MediaBudgetTracker,
  diagnostics: { timescale: number; logLevel: number; write: (text: string) => Promise<void> },
  signal?: AbortSignal
): AsyncGenerator<CropFrame> {
  const options = { limit: 24 / 255, round: 16, reset: 0, skip: 2, reset_count: 0,
    max_outliers: 0, mode: 0, high: 25 / 255, low: 15 / 255, mv_threshold: 8 };
  const names = Object.keys(options) as (keyof typeof options)[];
  for (const [index, part] of (argument ? argument.split(":") : []).entries()) {
    const equal = part.indexOf("=");
    const name = equal < 0 ? names[index] : part.slice(0, equal);
    if (!names.includes(name as keyof typeof options)) throw new Error("cropdetect: unsupported option");
    const key = name as keyof typeof options;
    const text = equal < 0 ? part : part.slice(equal + 1);
    const value = key === "mode" && text === "mvedges" ? 1 :
      key === "mode" && text === "black" ? 0 : text.trim() ? Number(text) : NaN;
    const maximum = key === "limit" ? 65535 : key === "low" || key === "high" || key === "mode" ? 1 :
      key === "mv_threshold" ? 100 : 2147483647;
    const floating = key === "limit" || key === "low" || key === "high";
    if (!Number.isFinite(value) || value < 0 || value > maximum || !floating && !Number.isInteger(value)) {
      throw new Error(`cropdetect: invalid ${key}`);
    }
    options[key] = floating ? Math.fround(value) : value;
  }
  if (options.mode !== 1) throw new Error("cropdetect: supported mode is mvedges");
  let round = options.round <= 1 ? 16 : options.round;
  if (round % 2) round *= 2;
  const limit = Math.fround(options.limit).toFixed(6);
  // MediaVideoFrame carries no motion-vector side data. The fallback needs no pixel scratch buffers.
  let count = 0, diagnosticBytes = 0;
  for await (const frame of frames) {
    if (count % 1024 === 0) await yieldTurn(signal);
    signal?.throwIfAborted();
    budget.checkCpu();
    if (count++ < options.skip) { yield frame; continue; }
    const shrinkWidth = frame.width % round, shrinkHeight = frame.height % round;
    const w = frame.width - shrinkWidth, h = frame.height - shrinkHeight;
    const x = Math.floor((Math.floor(shrinkWidth / 2) + 1) / 2) * 2;
    const y = Math.floor((Math.floor(shrinkHeight / 2) + 1) / 2) * 2;
    const metadataBytes = 1536 + Object.keys(frame.filterMetadata ?? {}).length * 16;
    let retained = false;
    try {
      // Reserve the frame wrapper, metadata keys/values and copied upstream entries before creating them.
      budget.allocateMemory(metadataBytes);
      const output = { ...frame, filterMetadata: { ...frame.filterMetadata,
        "lavfi.cropdetect.x1": "0", "lavfi.cropdetect.x2": String(frame.width - 1),
        "lavfi.cropdetect.y1": "0", "lavfi.cropdetect.y2": String(frame.height - 1),
        "lavfi.cropdetect.w": String(w), "lavfi.cropdetect.h": String(h),
        "lavfi.cropdetect.x": String(x), "lavfi.cropdetect.y": String(y),
        "lavfi.cropdetect.limit": limit
      } };
      if (diagnostics.logLevel >= 24) {
        try {
          budget.allocateMemory(1024);
          const report = "[cropdetect] Cannot detect: no motion vectors available" + (diagnostics.logLevel >= 32 ?
            `x1:0 x2:${frame.width - 1} y1:0 y2:${frame.height - 1} w:${w} h:${h} x:${x} y:${y}` +
            ` pts:${Math.round(frame.ptsSeconds * diagnostics.timescale)} t:${frame.ptsSeconds.toFixed(6)}` +
            ` limit:${limit} crop=${w}:${h}:${x}:${y}\n` : "");
          diagnosticBytes += report.length;
          budget.checkOutputBytes(diagnosticBytes);
          await diagnostics.write(report);
        } finally {
          budget.releaseMemory(1024);
        }
      }
      signal?.throwIfAborted();
      retained = true;
      yield output;
    } finally {
      if (!retained) budget.releaseMemory(metadataBytes);
    }
  }
}
