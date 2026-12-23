import type { MediaBudgetTracker, MediaProbeRecords, MediaProbeFrame } from "@poe-code/mp4-ast";
import { isStdin } from "./probe.js";

const videoRateAliases = new Map([
  ["pal", "25/1"], ["qpal", "25/1"], ["spal", "25/1"],
  ["ntsc", "30000/1001"], ["qntsc", "30000/1001"], ["sntsc", "30000/1001"],
  ["film", "24/1"], ["ntsc-film", "24000/1001"]
]);

/** Headerless raw packets do not require pixel decoding. A short tail is only a packet. */
export function probeRawVideo(bytes: Uint8Array, filename: string, size: string | undefined, pixelFormat: string | undefined, frameRate: string | undefined, budget: MediaBudgetTracker): MediaProbeRecords {
  const dimensions = size?.split("x").map(Number) ?? [];
  const [width = 0, height = 0] = dimensions;
  if (dimensions.length !== 2 || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0)
    throw new Error("rawvideo input requires a valid -video_size WIDTHxHEIGHT");
  pixelFormat ??= "yuv420p";
  if (pixelFormat !== "rgb24" && pixelFormat !== "yuv420p") throw new Error(`Unsupported rawvideo input pixel format '${pixelFormat}'`);
  const frameBytes = pixelFormat === "rgb24" ? width * height * 3
    : width * height + 2 * Math.ceil(width / 2) * Math.ceil(height / 2);
  if (!Number.isSafeInteger(frameBytes)) throw new Error("Invalid rawvideo frame size");
  const [numerator, denominator] = parseRawVideoRate(videoRateAliases.get(frameRate ?? "") ?? frameRate ?? "25");
  const fps = numerator / denominator;
  // Match FFprobe's tick * av_q2d(time_base), without inverting rounded fps.
  const timeBase = denominator / numerator;
  const seekable = !isStdin(filename);
  const bitRate = String(Math.round(frameBytes * fps * 8));
  const packets = Math.ceil(bytes.length / frameBytes), frames = Math.floor(bytes.length / frameBytes);
  budget.checkSamples(packets);
  const durationTicks = Math.round(bytes.length / frameBytes);
  const duration = (durationTicks * timeBase).toFixed(6);
  function* packetRows() {
    for (let index = 0; index < packets; index++) {
      budget.checkCpu();
      const time = (index * timeBase).toFixed(6);
      const size = Math.min(frameBytes, bytes.length - index * frameBytes);
      yield { codec_type: "video" as const, stream_index: 0, pts: index, pts_time: time, dts: index, dts_time: time,
        duration: 1, duration_time: timeBase.toFixed(6), pos: String(index * frameBytes),
        size: String(size), flags: size === frameBytes ? "K__" : "K_C" };
    }
  }
  function* frameRows(): Generator<MediaProbeFrame> {
    for (const packet of packetRows()) {
      if (Number(packet.size) !== frameBytes) continue;
      yield { media_type: "video", stream_index: 0, key_frame: 1, pts: packet.pts, pts_time: packet.pts_time,
        pkt_dts: packet.dts, pkt_dts_time: packet.dts_time, best_effort_timestamp: packet.pts,
        best_effort_timestamp_time: packet.pts_time, duration: 1, duration_time: packet.duration_time,
        pkt_pos: packet.pos, pkt_size: packet.size, width, height, pix_fmt: pixelFormat, pict_type: "I" };
    }
  }
  const stream = { index: 0, codec_name: "rawvideo", codec_long_name: "raw video", codec_type: "video" as const,
    codec_tag_string: pixelFormat === "rgb24" ? "RGB[24]" : "I420",
    codec_tag: pixelFormat === "rgb24" ? "0x18424752" : "0x30323449", width, height,
    coded_width: width, coded_height: height, pix_fmt: pixelFormat,
    has_b_frames: 0, level: -99, refs: 1,
    r_frame_rate: `${numerator}/${denominator}`, avg_frame_rate: estimateAverageRate(fps, packets), time_base: `${denominator}/${numerator}`,
    start_pts: 0, start_time: "0.000000", ...(seekable ? { duration_ts: durationTicks, duration } : {}), bit_rate: bitRate,
    nb_read_packets: String(packets), nb_read_frames: String(frames), disposition: {} };
  return {
    streams: [stream],
    format: { filename, nb_streams: 1, nb_programs: 0, nb_stream_groups: 0, format_name: "rawvideo",
      format_long_name: "raw video", start_time: "0.000000",
      ...(seekable ? { duration, size: String(bytes.length) } : {}),
      bit_rate: seekable ? String(durationTicks ? Math.floor(bytes.length * 8 * fps / durationTicks) : 0) : bitRate, probe_score: 0 },
    chapters: [], packets: packetRows(), frames: frameRows()
  };
}

function parseRawVideoRate(input: string): [number, number] {
  const invalid = new Error("rawvideo input requires a positive numeric rate for -framerate");
  if (input.length > 128) throw invalid;
  const terms = input.split(input.includes(":") ? ":" : "/");
  if (terms.length > 2) throw invalid;
  const values = terms.map(term => {
    term = term.trim();
    for (const character of term) {
      if (!"0123456789.eE+-".includes(character)) throw invalid;
    }
    const value = Number(term);
    if (!Number.isFinite(value) || value <= 0 || value > Number.MAX_SAFE_INTEGER) throw invalid;
    return value;
  });
  const rate = values[0]! / (values[1] ?? 1);
  if (!Number.isFinite(rate) || rate <= 0 || rate > 2147483647) throw invalid;

  // Continued fractions choose the nearest bounded rational, as av_parse_video_rate does.
  // Retry with the signed 32-bit bound if the normal bound rounds a tiny rate to zero.
  for (const limit of [1001000, 2147483647]) {
    const [numerator, denominator] = reduceVideoRate(rate, limit);
    if (numerator > 0 && denominator > 0) return [numerator, denominator];
  }
  throw invalid;
}

// FFmpeg's default probe trusts clocks in [5, 101) fps and stops before
// accumulating durations. Otherwise it starts counting at the third packet.
// Every raw packet lasts one tick, so the observed rate equals the clock rate.
function estimateAverageRate(fps: number, packets: number): string {
  if (packets < 3 || (fps >= 5 && fps < 101)) return "0/0";
  const [numerator, denominator] = reduceVideoRate(fps, 60000);
  const observed = numerator / denominator;
  let bestRate = observed;
  let bestError = 0.01;
  // libavformat's standard rates: twelfths through 30, integers through 60,
  // high frame rates, then NTSC rates. Only snap within one percent.
  for (let index = 0; index < 399; index++) {
    const rate = index < 360 ? (index + 1) / 12
      : index < 390 ? index - 329
      : index < 393 ? [80, 120, 240][index - 390]!
      : [24, 30, 60, 12, 15, 48][index - 393]! * 1000 / 1001;
    const error = Math.abs(observed / rate - 1);
    if (error < bestError) {
      bestError = error;
      bestRate = rate;
    }
  }
  return reduceVideoRate(bestRate, 60000).join("/");
}

function reduceVideoRate(rate: number, limit: number): [number, number] {
  let value = rate, numerator = 1, denominator = 0, previousNumerator = 0, previousDenominator = 1;
  for (let step = 0; step < 64; step++) {
    let whole = Math.floor(value);
    const nextNumerator = whole * numerator + previousNumerator;
    const nextDenominator = whole * denominator + previousDenominator;
    if (nextNumerator > limit || nextDenominator > limit) {
      whole = Math.min(numerator ? Math.floor((limit - previousNumerator) / numerator) : Infinity,
        denominator ? Math.floor((limit - previousDenominator) / denominator) : Infinity);
      const boundedNumerator = whole * numerator + previousNumerator;
      const boundedDenominator = whole * denominator + previousDenominator;
      if (Math.abs(boundedNumerator / boundedDenominator - rate) < Math.abs(numerator / denominator - rate)) {
        numerator = boundedNumerator;
        denominator = boundedDenominator;
      }
      break;
    }
    [previousNumerator, numerator] = [numerator, nextNumerator];
    [previousDenominator, denominator] = [denominator, nextDenominator];
    if (numerator / denominator === rate) break;
    value = 1 / (value - whole);
  }
  return [numerator, denominator];
}
