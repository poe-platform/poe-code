import { ImageSequenceRate } from "./image-sequence-rate.js";
import type { MediaAstPlugin, MediaBudgetTracker } from "@poe-code/mp4-ast";
import type { ProbeResult, ProbePacket, ProbeFrame } from "./probe-types.js";

export function imageSequenceFilename(pattern: string, number: number): string | undefined {
  let filename = "", numbered = false;
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] !== "%") { filename += pattern[i]; continue; }
    i++;
    if (pattern[i] === "%") { filename += "%"; continue; }
    let width = 0;
    while (i < pattern.length && pattern[i]! >= "0" && pattern[i]! <= "9") {
      width = width * 10 + Number(pattern[i++]);
      if (width > 1024) throw new Error("Image sequence padding is too large");
    }
    if (pattern[i] !== "d" || numbered) return undefined;
    filename += String(number).padStart(width, "0");
    numbered = true;
  }
  return numbered ? filename : undefined;
}

export function imagePathMetadata(filename: string) {
  return {
    tags: { "lavf.image2dec.source_path": filename, "lavf.image2dec.source_basename": filename.slice(filename.lastIndexOf("/") + 1) },
    side_data_list: [{ side_data_type: "Strings Metadata" }]
  };
}

export async function probeImageSequence(
  pattern: string, plugin: MediaAstPlugin, readInput: (path: string) => Promise<Uint8Array>,
  budget: MediaBudgetTracker, signal: AbortSignal, frameRate: string | undefined, startNumber: number, startNumberRange: number,
  showPackets: boolean, showFrames: boolean, exportPathMetadata: boolean, tsFromFile: number, readMtime: (path: string) => Promise<bigint>, filenames?: AsyncGenerator<string>, expandSequence = true
): Promise<ProbeResult> {
  const rate = (frameRate ?? "25").split("/").map(Number);
  let numerator = rate[0]!, denominator = rate[1] ?? 1;
  if (rate.length > 2 || !Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || numerator <= 0 || denominator <= 0)
    throw new Error("image2 input requires a positive integer or fraction for -framerate");
  let divisor = numerator, remainder = denominator;
  while (remainder !== 0) [divisor, remainder] = [remainder, divisor % remainder];
  numerator /= divisor;
  denominator /= divisor;
  const fps = numerator / denominator;
  const timestampRate = tsFromFile === 2 ? new ImageSequenceRate() : undefined;
  const numbered = expandSequence && !filenames && imageSequenceFilename(pattern, 0) !== undefined;
  let startPts: number | bigint = 0;
  const ticksPerSecond = tsFromFile === 2 ? 1_000_000_000 : 1;
  let first: ProbeResult | undefined, count = 0;
  const packets: ProbePacket[] = [], frames: ProbeFrame[] = [];
  try {
    for (let number = startNumber; ; number++) {
      signal.throwIfAborted();
      budget.checkCpu();
      const next = await filenames?.next();
      if (next?.done) break;
      const filename = next ? next.value : numbered ? imageSequenceFilename(pattern, number)! : pattern;
      let bytes: Uint8Array;
      try { bytes = await readInput(filename); }
      catch (error) {
        if (filenames || (error as { code?: string }).code !== "ENOENT") throw error;
        if (numbered && count === 0 && number - startNumber < startNumberRange - 1) continue;
        break;
      } finally {
        signal.throwIfAborted();
        budget.checkCpu();
      }
      budget.checkSamples(count + 1);
      const probe = plugin.probe(bytes, { filename, budget, showPackets, showFrames });
      first ??= probe;
      const mtime = tsFromFile ? await readMtime(filename) : 0n;
      timestampRate?.add(mtime);
      const pts = tsFromFile === 1 ? Number(mtime / 1_000_000_000n - (mtime % 1_000_000_000n < 0n ? 1n : 0n)) : tsFromFile === 2 ? mtime : count;
      if (count === 0) startPts = pts;
      const time = (tsFromFile ? Number(pts) / ticksPerSecond : count / fps).toFixed(6);
      const duration = tsFromFile === 2 ? {} : { duration: 1, duration_time: (tsFromFile === 1 ? 1 : 1 / fps).toFixed(6) };
      for (const { duration: ignoredDuration, duration_time: ignoredDurationTime, ...packet } of probe.packets ?? [])
        packets.push({ ...packet, ...(exportPathMetadata ? imagePathMetadata(filename) : {}), pts, pts_time: time, dts: pts, dts_time: time, ...duration });
      for (const { duration: ignoredDuration, duration_time: ignoredDurationTime, ...frame } of probe.frames ?? [])
        frames.push({ ...frame, pts, pts_time: time, pkt_dts: pts, pkt_dts_time: time,
          best_effort_timestamp: pts, best_effort_timestamp_time: time, ...duration });
      count++;
      if (!numbered && !filenames) break;
    }
  } finally { await filenames?.return(undefined); }
  if (!first) throw new Error(`${pattern}: No matching image sequence files found`);
  const duration = (count / fps).toFixed(6);
  const reportedRate = timestampRate?.rate() ?? (tsFromFile === 1 ? "1/1" : `${numerator}/${denominator}`);
  // Whole-second image2 packets each contribute one tick after the first two frames.
  const averageRate = timestampRate?.averageRate(reportedRate) ?? (tsFromFile === 1 && count <= 2 ? "0/0" : reportedRate);
  return { ...first,
    streams: first.streams.map(stream => ({ ...stream,
      r_frame_rate: reportedRate,
      avg_frame_rate: averageRate,
      time_base: tsFromFile ? `1/${ticksPerSecond}` : `${denominator}/${numerator}`,
      duration_ts: tsFromFile ? undefined : count, duration: tsFromFile ? undefined : duration,
      nb_frames: undefined, nb_read_packets: String(count), nb_read_frames: String(count),
      ...(tsFromFile ? { start_pts: startPts, start_time: (Number(startPts) / ticksPerSecond).toFixed(6) } : {}) })),
    format: { ...first.format, filename: pattern, duration: tsFromFile ? "N/A" : duration,
      size: "N/A", bit_rate: "N/A",
      ...(tsFromFile ? { start_time: (Number(startPts) / ticksPerSecond).toFixed(6) } : {}) },
    packets, frames
  };
}
