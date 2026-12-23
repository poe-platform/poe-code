import type { MediaAstPlugin, MediaBudgetTracker, MediaProbeResult, MediaProbePacket, MediaProbeFrame } from "@poe-code/mp4-ast";
import { MediaLimitExceededError } from "@poe-code/mp4-ast";
import { applyImageFrameRate, parseImageFrameRate } from "./image-framerate.js";

/** Probe each complete image without decoding or retaining its raster. */
export function probeImagePipe(bytes: Uint8Array, plugin: MediaAstPlugin, options: Parameters<MediaAstPlugin["probe"]>[1], budget: MediaBudgetTracker, frameRate: string | undefined): MediaProbeResult {
  const codec = bytes[0] === 137 ? "png" : bytes[0] === 255 ? "mjpeg" : bytes[0] === 66 ? "bmp"
    : bytes[0] === 80 ? ({ 49: "pbm", 50: "pgm", 51: "ppm", 52: "pbm", 53: "pgm", 54: "ppm", 55: "pam" } as Record<number, string>)[bytes[1]!] : undefined;
  if (!codec || !options?.showPackets && !options?.showFrames) {
    const probe = plugin.probe(bytes, options);
    return frameRate === undefined ? probe : applyImageFrameRate(probe, frameRate);
  }
  const { numerator, denominator } = parseImageFrameRate(frameRate ?? "25");
  const fps = numerator / denominator;
  const packets: MediaProbePacket[] = [], frames: MediaProbeFrame[] = [];
  let first: MediaProbeResult | undefined, count = 0;
  for (let start = 0; start < bytes.length;) {
    budget.checkCpu();
    budget.checkSamples(count + 1);
    const end = imagePipeFrameEnd(bytes, start, codec, budget);
    const probe = plugin.probe(bytes.subarray(start, end), options);
    first ??= probe;
    const stream = probe.streams[0]!;
    for (const [limit, actual] of [["maxFrames", count + 1], ["maxPixelsPerFrame", (stream.width ?? 0) * (stream.height ?? 0)]] as const) {
      const maximum = budget.limits[limit];
      if (maximum !== undefined && actual > maximum) throw new MediaLimitExceededError(limit, maximum, actual);
    }
    const time = (count / fps).toFixed(6), duration = (1 / fps).toFixed(6);
    for (const packet of probe.packets ?? []) {
      budget.allocateMemory(512);
      packets.push({ ...packet, pts: count, pts_time: time, dts: count, dts_time: time,
        duration: 1, duration_time: duration, pos: String(start), size: String(end - start) });
    }
    for (const frame of probe.frames ?? []) {
      budget.allocateMemory(512);
      frames.push({ ...frame, pts: count, pts_time: time, pkt_dts: count, pkt_dts_time: time,
        best_effort_timestamp: count, best_effort_timestamp_time: time,
        duration: 1, duration_time: duration, pkt_pos: String(start), pkt_size: String(end - start) });
    }
    count++;
    start = end;
  }
  if (!first) throw new Error("Empty image2pipe input");
  const duration = (count / fps).toFixed(6);
  return { ...first, packets, frames,
    streams: first.streams.map(stream => ({ ...stream, r_frame_rate: `${numerator}/${denominator}`,
      avg_frame_rate: `${numerator}/${denominator}`, time_base: `${denominator}/${numerator}`,
      duration_ts: count, duration, nb_read_frames: String(count), nb_read_packets: String(count) })),
    format: { ...first.format, duration, size: String(bytes.length), bit_rate: String(Math.floor(bytes.length * 8 * fps / count)) }
  };
}

/** Find one encoded packet without mistaking signatures inside pixel data for frames. */
function imagePipeFrameEnd(bytes: Uint8Array, start: number, codec: string, budget: MediaBudgetTracker): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const invalid = () => new Error(`Invalid or truncated image2pipe ${codec} frame`);
  const requireBytes = (offset: number, length: number) => {
    if (!Number.isSafeInteger(length) || length < 0 || offset + length > bytes.length) throw invalid();
  };
  let offset = start;
  if (codec === "png") {
    if (![137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[start + i] === byte)) throw invalid();
    offset += 8;
    for (;;) {
      budget.checkCpu();
      requireBytes(offset, 12);
      const length = view.getUint32(offset);
      const end = view.getUint32(offset + 4) === 0x49454e44;
      requireBytes(offset, length + 12);
      offset += length + 12;
      if (end) {
        if (length !== 0) throw invalid();
        return offset;
      }
    }
  }
  if (codec === "bmp") {
    requireBytes(start, 14);
    if (bytes[start] !== 66 || bytes[start + 1] !== 77) throw invalid();
    const length = view.getUint32(start + 2, true);
    if (length < 14) throw invalid();
    requireBytes(start, length);
    return start + length;
  }
  if (codec === "ppm" || codec === "pgm" || codec === "pbm") {
    const magic = bytes[start + 1];
    if (bytes[start] !== 80 || !(codec === "ppm" ? [51, 54] : codec === "pbm" ? [49, 52] : [50, 53]).includes(magic!)) throw invalid();
    offset += 2;
    const whitespace = (byte: number | undefined) => byte === 32 || byte !== undefined && byte >= 9 && byte <= 13;
    const number = () => {
      while (offset < bytes.length) {
        budget.checkCpu();
        if (bytes[offset] === 35) {
          while (offset < bytes.length && bytes[offset] !== 10 && bytes[offset] !== 13) { budget.checkCpu(); offset++; }
        } else if (whitespace(bytes[offset])) offset++;
        else break;
      }
      const begin = offset;
      let value = 0;
      while (offset < bytes.length && bytes[offset]! >= 48 && bytes[offset]! <= 57) {
        budget.checkCpu();
        value = value * 10 + bytes[offset++]! - 48;
        if (!Number.isSafeInteger(value)) throw invalid();
      }
      if (offset === begin || offset < bytes.length && !whitespace(bytes[offset]) && bytes[offset] !== 35) throw invalid();
      return value;
    };
    const width = number(), height = number(), max = codec === "pbm" ? 1 : number();
    const samples = width * height * (codec === "ppm" ? 3 : 1);
    if (!width || !height || !Number.isSafeInteger(samples) || max < 1 || max > 65535) throw invalid();
    if (magic === 52 || magic === 53 || magic === 54) {
      if (!whitespace(bytes[offset])) throw invalid();
      offset++;
      const length = magic === 52 ? Math.ceil(width / 8) * height : samples * (max > 255 ? 2 : 1);
      requireBytes(offset, length);
      return offset + length;
    }
    for (let i = 0; i < samples; i++) {
      budget.checkCpu();
      if (number() > max) throw invalid();
    }
    while (whitespace(bytes[offset])) { budget.checkCpu(); offset++; }
    return offset;
  }
  if (codec === "mjpeg") {
    if (bytes[start] !== 255 || bytes[start + 1] !== 216) throw invalid();
    offset += 2;
    let scan = false;
    for (;;) {
      budget.checkCpu();
      requireBytes(offset, 2);
      if (bytes[offset++] !== 255) {
        if (scan) continue;
        throw invalid();
      }
      while (bytes[offset] === 255) { budget.checkCpu(); offset++; }
      requireBytes(offset, 1);
      const marker = bytes[offset++]!;
      if (scan && (marker === 0 || marker >= 208 && marker <= 215)) continue;
      if (marker === 217) return offset;
      if (marker === 216 || marker === 0) throw invalid();
      if (marker === 1) continue;
      requireBytes(offset, 2);
      const length = view.getUint16(offset);
      if (length < 2) throw invalid();
      requireBytes(offset, length);
      offset += length;
      scan = marker === 218;
    }
  }
  if (codec === "pam") {
    if (bytes[start] !== 80 || bytes[start + 1] !== 55) throw invalid();
    const fields = new Map<string, number>();
    for (;;) {
      const begin = offset;
      while (offset < bytes.length && bytes[offset] !== 10) { budget.checkCpu(); offset++; }
      requireBytes(offset, 1);
      const line = new TextDecoder().decode(bytes.subarray(begin, offset++)).trim();
      if (line === "ENDHDR") break;
      const separator = line.indexOf(" ");
      const key = line.slice(0, separator);
      if (["WIDTH", "HEIGHT", "DEPTH", "MAXVAL"].includes(key)) fields.set(key, Number(line.slice(separator + 1).trim()));
    }
    const width = fields.get("WIDTH"), height = fields.get("HEIGHT"), depth = fields.get("DEPTH"), max = fields.get("MAXVAL");
    if (![width, height, depth, max].every(value => value !== undefined && Number.isSafeInteger(value) && value > 0) || max! > 65535) throw invalid();
    const length = width! * height! * depth! * (max! > 255 ? 2 : 1);
    requireBytes(offset, length);
    return offset + length;
  }
  throw new Error(`Unsupported image2pipe decoder '${codec}'`);
}
