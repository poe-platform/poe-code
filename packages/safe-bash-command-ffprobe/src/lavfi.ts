import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { ProbeSourceRecords, ProbeStream, ProbeFrame } from "./probe-types.js";

/** Finite source metadata needs clocks and sizes, not generated PCM or pixels. */
export function probeLavfi(source: string, budget: MediaBudgetTracker, signal: AbortSignal, count: boolean): ProbeSourceRecords {
  signal.throwIfAborted();
  budget.checkCpu();
  const equals = source.indexOf("=");
  const name = equals < 0 ? source : source.slice(0, equals);
  if (!["sine", "color", "testsrc"].includes(name) || [",", ";", "[", "]", "'", "\\"].some(token => source.includes(token)))
    throw new Error("Unsupported lavfi graph: expected one finite sine, color or testsrc source");
  const audio = name === "sine";
  const aliases: Record<string, string> = audio
    ? { f: "frequency", r: "sample_rate", d: "duration" }
    : { s: "size", r: "rate", d: "duration" };
  const allowed = audio ? ["frequency", "sample_rate", "duration", "samples_per_frame"] : ["size", "rate", "duration"];
  const values = new Map<string, string>();
  for (const part of equals < 0 ? [] : source.slice(equals + 1).split(":")) {
    budget.checkCpu(); signal.throwIfAborted();
    const separator = part.indexOf("=");
    const key = part.slice(0, separator);
    const option = aliases[key] ?? key;
    if (separator < 1 || !allowed.includes(option)) throw new Error(`Unsupported lavfi ${name} option: ${part}`);
    values.set(option, part.slice(separator + 1));
  }
  function numeric(text: string, option: string, zero = false): number {
    const value = Number(text);
    if (!text || [...text].some(character => !"0123456789.eE+-".includes(character)) || !Number.isFinite(value) ||
        (zero ? value < 0 : value <= 0) || value > Number.MAX_SAFE_INTEGER)
      throw new Error(`Invalid lavfi ${option}: ${text}`);
    return value;
  }
  if (!values.has("duration")) throw new Error("lavfi sources require a finite duration");
  const duration = numeric(values.get("duration")!, "duration", true);
  budget.checkDuration(duration);
  budget.checkStreams(1);
  let width = 0, height = 0, numerator = 1, denominator = 1, frameSamples = 1, samples: number;
  if (audio) {
    numeric(values.get("frequency") ?? "440", "frequency", true);
    numerator = numeric(values.get("sample_rate") ?? "44100", "sample_rate");
    frameSamples = numeric(values.get("samples_per_frame") ?? "1024", "samples_per_frame");
    if (!Number.isInteger(numerator) || numerator > 2147483647 || !Number.isInteger(frameSamples) || frameSamples > 2147483647)
      throw new Error("Invalid lavfi sample rate or samples per frame");
    samples = Math.round(duration * numerator);
  } else {
    const dimensions = (values.get("size") ?? "320x240").split("x");
    if (dimensions.length !== 2) throw new Error("Invalid lavfi video size");
    width = numeric(dimensions[0]!, "width"); height = numeric(dimensions[1]!, "height");
    if (!Number.isInteger(width) || !Number.isInteger(height)) throw new Error("Invalid lavfi video size");
    if (name === "color") { width -= width % 2; height -= height % 2; }
    if (!width || !height || !Number.isSafeInteger(width * height * 3)) throw new Error("Invalid lavfi video size");
    const rate = (values.get("rate") ?? "25").split("/");
    if (rate.length > 2) throw new Error("Invalid lavfi video rate");
    numerator = numeric(rate[0]!, "rate"); denominator = numeric(rate[1] ?? "1", "rate");
    if (!Number.isInteger(numerator) || !Number.isInteger(denominator) || numerator > 2147483647 || denominator > 2147483647)
      throw new Error("Unsupported lavfi rate: use an integer or integer ratio");
    let a = numerator, b = denominator;
    while (b) { [a, b] = [b, a % b]; }
    numerator /= a; denominator /= a;
    samples = Math.ceil(duration * numerator / denominator);
  }
  if (!Number.isSafeInteger(samples)) throw new Error("Invalid lavfi source length");
  const frames = Math.ceil(samples / frameSamples);
  const pixelFormat = name === "color" ? "yuv420p" : "rgb24";
  const frameBytes = width * height * (name === "color" ? 1.5 : 3);
  let admitted = 0;
  async function* positions() {
    for (let index = 0; index < frames; index++) {
      signal.throwIfAborted(); budget.checkCpu();
      // Packet and frame iterators describe the same source; charge each frame once.
      if (index >= admitted) {
        budget.checkSamples(index + 1);
        budget.recordFrame(audio ? 1 : width, audio ? 1 : height);
        admitted = index + 1;
      }
      if (index % 256 === 0) await yieldTurn(signal);
      yield index;
    }
  }
  async function* packets() {
    for await (const index of positions()) {
      const pts = index * frameSamples;
      const length = Math.min(frameSamples, samples - pts);
      const time = (pts * denominator / numerator).toFixed(6);
      yield { codec_type: audio ? "audio" as const : "video" as const, stream_index: 0,
        pts, pts_time: time, dts: pts, dts_time: time, duration: length,
        duration_time: (length * denominator / numerator).toFixed(6),
        size: String(audio ? length * 2 : frameBytes), pos: "-1", flags: "K__" };
    }
  }
  async function* frameRows(): AsyncGenerator<ProbeFrame> {
    for await (const packet of packets()) yield {
      media_type: audio ? "audio" : "video", stream_index: 0, key_frame: 1,
      pts: packet.pts, pts_time: packet.pts_time, pkt_dts: packet.dts, pkt_dts_time: packet.dts_time,
      best_effort_timestamp: packet.pts, best_effort_timestamp_time: packet.pts_time,
      duration: packet.duration, duration_time: packet.duration_time, pkt_size: packet.size,
      ...(audio ? { sample_fmt: "s16", nb_samples: packet.duration, channels: 1, channel_layout: "mono" }
        : { width, height, pix_fmt: pixelFormat, pict_type: "I", sample_aspect_ratio: "1:1" })
    };
  }
  const stream: ProbeStream = {
    index: 0, codec_name: audio ? "pcm_s16le" : "rawvideo", codec_type: audio ? "audio" : "video",
    codec_long_name: audio ? "PCM signed 16-bit little-endian" : "raw video",
    codec_tag_string: audio ? "[0][0][0][0]" : name === "color" ? "I420" : "RGB[24]",
    codec_tag: audio ? "0x0000" : name === "color" ? "0x30323449" : "0x18424752",
    time_base: `${denominator}/${numerator}`, start_pts: 0, start_time: "0.000000",
    r_frame_rate: audio ? "0/0" : `${numerator}/${denominator}`, avg_frame_rate: "0/0",
    nb_read_frames: String(frames), nb_read_packets: String(frames), disposition: {},
    ...(audio ? { sample_fmt: "s16", sample_rate: String(numerator), channels: 1, channel_layout: "mono", bits_per_sample: 16,
      bit_rate: String(numerator * 16) }
      : { width, height, coded_width: width, coded_height: height, pix_fmt: pixelFormat, sample_aspect_ratio: "1:1" })
  };
  return {
    streams: { async *[Symbol.asyncIterator]() {
      if (count) for await (const index of positions()) void index;
      yield stream;
    } },
    format: { filename: source, nb_streams: 1, nb_programs: 0, nb_stream_groups: 0, format_name: "lavfi",
      format_long_name: "Libavfilter virtual input device", start_time: "0.000000", probe_score: 25 },
    chapters: [], packets: packets(), frames: frameRows()
  };
}
