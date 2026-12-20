import { yieldTurn } from "safe-bash-contracts/yield";
import { readIntervalTicks, type parseReadIntervals } from "./read-intervals.js";
import { parseImageFrameRate } from "./image-framerate.js";
import { ImageSequenceRate } from "./image-sequence-rate.js";
import { MediaLimitExceededError, type MediaAstPlugin, type MediaBudgetTracker } from "@poe-code/mp4-ast";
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
  showPackets: boolean, showFrames: boolean, exportPathMetadata: boolean, tsFromFile: number, readMtime: (path: string) => Promise<bigint>, filenames?: AsyncGenerator<string>, expandSequence = true, loop = false, intervals?: ReturnType<typeof parseReadIntervals>
): Promise<ProbeResult> {
  const { numerator, denominator } = parseImageFrameRate(frameRate ?? "25");
  const fps = numerator / denominator;
  const timestampRate = tsFromFile === 2 ? new ImageSequenceRate() : undefined;
  const numbered = expandSequence && !filenames && imageSequenceFilename(pattern, 0) !== undefined;
  let startPts: number | bigint = 0;
  const ticksPerSecond = tsFromFile === 2 ? 1_000_000_000 : 1;
  let first: ProbeResult | undefined, count = 0, firstNumber = startNumber;
  let sequenceLength: number | undefined;
  const globNames: string[] = [];
  let reservedNames = 0;
  const limit = imageSequenceReadLimit(intervals, tsFromFile ? undefined : `${denominator}/${numerator}`);
  const packets: ProbePacket[] = [], frames: ProbeFrame[] = [];
  try {
    for (let number = startNumber; !first || limit === undefined || count < limit; number++) {
      signal.throwIfAborted();
      budget.checkCpu();
      if (count && count % 256 === 0) await yieldTurn(signal);
      const next = sequenceLength === undefined ? await filenames?.next() : undefined;
      if (next?.done) {
        if (!loop || !count) break;
        sequenceLength = count;
      }
      const filename = filenames ? next && !next.done ? next.value : globNames[count % sequenceLength!]!
        : numbered ? imageSequenceFilename(pattern, sequenceLength === undefined ? number : firstNumber + count % sequenceLength)!
        : pattern;
      let bytes: Uint8Array;
      try { bytes = await readInput(filename); }
      catch (error) {
        if (filenames || (error as { code?: string }).code !== "ENOENT") throw error;
        if (numbered && count === 0 && number - startNumber < startNumberRange - 1) continue;
        if (loop && numbered && count && sequenceLength === undefined) {
          sequenceLength = count;
          continue;
        }
        break;
      } finally {
        signal.throwIfAborted();
        budget.checkCpu();
      }
      if (!count) firstNumber = number;
      if (loop && filenames && sequenceLength === undefined) {
        reservedNames += filename.length * 2;
        budget.allocateMemory(filename.length * 2);
        globNames.push(filename);
      }
      budget.checkSamples(count + 1);
      if (budget.limits.maxFrames !== undefined && count >= budget.limits.maxFrames)
        throw new MediaLimitExceededError("maxFrames", budget.limits.maxFrames, count + 1);
      const probe = plugin.probe(bytes, { filename, budget, showPackets, showFrames });
      first ??= probe;
      const mtime = tsFromFile ? await readMtime(filename) : 0n;
      signal.throwIfAborted();
      budget.checkCpu();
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
      if (!loop && !numbered && !filenames) break;
    }
  } finally {
    budget.releaseMemory(reservedNames);
    await filenames?.return(undefined);
  }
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

/** Last source packet needed by the interval selector; image2 has one keyframe per file. */
function imageSequenceReadLimit(intervals: ReturnType<typeof parseReadIntervals> | undefined, timeBase: string | undefined): number | undefined {
  if (!intervals) return undefined;
  const [numerator, denominator] = timeBase?.split("/").map(Number) ?? [];
  const fps = timeBase === undefined ? undefined : denominator! / numerator!;
  let cursor = 0, current = 0, limit = 0;
  for (const [index, interval] of intervals.entries()) {
    if (interval.end === undefined) return undefined;
    if (interval.start !== undefined) {
      if (fps === undefined) return undefined;
      cursor = Math.max(0, readIntervalTicks(interval.start + (interval.relativeStart ? current : 0), timeBase!));
    }
    if (interval.packets) cursor += interval.end;
    else {
      if (fps === undefined) return undefined;
      cursor = Math.max(cursor, Math.ceil((interval.end + (interval.relativeEnd ? cursor / fps : 0)) * fps));
    }
    limit = Math.max(limit, cursor);
    // The selector consumes the boundary packet before continuing to the next interval.
    if (fps !== undefined) current = cursor / fps;
    if (index + 1 < intervals.length) cursor++;
  }
  return limit;
}
