import { decodeUtf8, encodeUtf8 } from "../binary.js";
import { buildProbeResultFromDoc, concatMp4, sliceMp4 } from "../mp4.js";
import type { MediaAstPlugin, MediaDocument, MediaSample, ParseMediaOptions } from "../types.js";

function readLyric(line: string): { pts: number; text: string } | undefined {
  if (!line.startsWith("[")) return undefined;
  const end = line.indexOf("]");
  const negative = line[1] === "-";
  const parts = line.slice(negative ? 2 : 1, end).split(":");
  if (end < 0 || parts.length !== 2) return undefined;
  const [minutes, seconds] = parts;
  const fraction = seconds!.split(".");
  if (fraction.length !== 2 || ![minutes!, ...fraction].every(part =>
    part.length > 0 && [...part].every(c => c >= "0" && c <= "9"))) return undefined;
  // FFmpeg reads the field after the dot as integer centiseconds, regardless of its width.
  const pts = (Number(minutes) * 60000 + Number(fraction[0]) * 1000 + Number(fraction[1]) * 10) * (negative ? -1 : 1);
  if (!Number.isSafeInteger(pts)) return undefined;
  return { pts, text: line.slice(end + 1) };
}

function parseLrc(bytes: Uint8Array, options?: ParseMediaOptions): MediaDocument {
  const samples: MediaSample[] = [];
  const metadata: Record<string, string> = {};
  const custom: Record<string, string> = {};
  const customKeys = new Map<string, string>();
  const rawPackets = options?.decodeSubtitles === false;
  let offset = 0;
  for (let cursor = 0; cursor < bytes.length;) {
    const position = cursor;
    const newline = bytes.indexOf(10, cursor);
    cursor = newline < 0 ? bytes.length : newline + 1;
    let raw = bytes.subarray(position, cursor);
    if (position === 0 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) raw = raw.subarray(3);
    // The demuxer drops CR bytes but keeps LF in the packet payload.
    if (rawPackets && raw.includes(13)) raw = raw.filter(byte => byte !== 13);
    let line = decodeUtf8(raw);
    if (line.endsWith("\n")) line = line.slice(0, -1);
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (line.startsWith("[offset:") && line.endsWith("]")) {
      const value = line.slice(8, -1).trim();
      const digits = value.startsWith("+") || value.startsWith("-") ? value.slice(1) : value;
      if (digits.length > 0 && [...digits].every(c => c >= "0" && c <= "9") && Number.isSafeInteger(Number(value))) {
        offset = Number(value);
      }
      continue;
    }
    let text = line;
    const timestamps: number[] = [];
    for (let cue = readLyric(text); cue; cue = readLyric(text)) {
      timestamps.push(cue.pts - offset);
      text = cue.text;
    }
    if (timestamps.length === 0) {
      const colon = line.indexOf(":");
      const end = line.indexOf("]");
      let start = 0;
      while (line[start] === " " || line[start] === "\t") start++;
      // FFmpeg skips indentation to recognize headers, but reads keys from column 1.
      if (line[start] === "[" && line[start + 1]! >= "a" && line[start + 1]! <= "z" && colon > start + 1 && end > colon) {
        const value = line.slice(colon + 1, end);
        const key = line.slice(1, colon);
        const normalized = key.toLowerCase();
        switch (normalized) {
          case "ti": metadata.title = value; break;
          case "ar": metadata.artist = value; break;
          case "al": metadata.album = value; break;
          case "au": custom.author = value; break;
          case "by": custom.creator = value; break;
          case "re": custom.encoder = value; break;
          case "ve": custom.encoder_version = value; break;
          case "length": custom.length = value; break;
          default: {
            const previous = customKeys.get(normalized);
            if (previous !== undefined) delete custom[previous];
            customKeys.set(normalized, key);
            custom[key] = value;
            break;
          }
        }
      }
      continue;
    }
    // FFmpeg scans the displayed-text prefix separately from cue timestamps.
    let start = 0;
    let brackets = 0;
    for (; start < text.length; start++) {
      const char = text[start]!;
      if (char === " " || char === "\t") continue;
      if (char === "[") brackets++;
      else if (char === "]" && brackets > 0) brackets--;
      else if (!(brackets > 0 && (char === ":" || char === "." || char === "-" ||
        (char >= "0" && char <= "9")))) break;
    }
    // Timestamp prefixes are ASCII; slicing the original bytes retains non-UTF8 lyrics.
    const data = rawPackets ? raw.subarray(line.length - text.length + start) : encodeUtf8(text.slice(start));
    for (const pts of timestamps) {
      samples.push({ pts, dts: pts, cts: 0, duration: 0,
        data, size: data.length, offset: rawPackets ? position : 0, isKeyframe: true, sampleDescriptionIndex: 1 });
    }
  }
  samples.sort((a, b) => a.pts - b.pts);
  const timed = samples.map((sample, i) => ({ ...sample,
    // FFmpeg uses UINT32_MAX milliseconds for a subtitle with no known end.
    duration: samples[i + 1] ? samples[i + 1]!.pts - sample.pts : 0xffffffff }));
  const duration = samples.at(-1)?.pts ?? 0;
  return { containerFormat: "lrc", timescale: 1000, duration, durationSeconds: duration / 1000,
    tracks: [{ id: 1, type: "subtitle", handlerType: "sbtl", timescale: 1000, duration,
      language: "und", enabled: true, codecDescriptions: [{ formatFourCC: "text", codecName: "text" }], samples: timed }],
    metadata: { ...metadata, ...(Object.keys(custom).length > 0 ? { custom } : {}) }, byteLength: bytes.length };
}

export function lrcAst(): MediaAstPlugin {
  return {
    id: "lrc", formatName: "lrc", formatLongName: "LRC lyrics",
    extensions: ["lrc"], mimeTypes: [], canDemux: true, canMux: true,
    supportedVideoCodecs: [], supportedAudioCodecs: [],
    detect(bytes) {
      return decodeUtf8(bytes.subarray(0, 4096)).split("\n").some(line => readLyric(line) !== undefined);
    },
    parse: parseLrc,
    serialize(doc) {
      const track = doc.tracks.find(t => t.type === "subtitle");
      const lines: string[] = [];
      const tags: Record<string, string> = { title: "ti", artist: "ar", album: "al", author: "au", creator: "by", encoder: "re" };
      // FFmpeg's explicit metadata is already stored in custom in argument order.
      const { custom, ...metadata } = doc.metadata;
      for (const [key, value] of Object.entries({ ...custom, ...metadata })) {
        const tag = Object.hasOwn(tags, key) ? tags[key] : key;
        if (typeof value === "string" && value) {
          lines.push(`[${tag}:${value.replaceAll("\n", " ")}]\n`);
          if (key === "encoder" && value.startsWith("Lavf")) lines.push(`[ve:${value.slice(4).replaceAll("\n", " ")}]\n`);
        }
      }
      lines.push("\n");
      for (const sample of track?.samples ?? []) {
        // Scale the integer timestamp before division to preserve half-centisecond ties.
        const time = Math.round(sample.pts * 100 / track!.timescale);
        const minutes = String(Math.floor(time / 6000)).padStart(2, "0");
        const seconds = String(Math.floor(time / 100) % 60).padStart(2, "0");
        const fraction = String(time % 100).padStart(2, "0");
        for (const line of decodeUtf8(sample.data).split("\n")) {
          lines.push(`[${minutes}:${seconds}.${fraction}]${line}\n`);
        }
      }
      return encodeUtf8(lines.join(""));
    },
    probe(bytes, options) {
      const doc = parseLrc(bytes, { decodeSubtitles: false });
      const probe = buildProbeResultFromDoc(doc, bytes.length, options?.filename ?? "input.lrc", {
        ...options, formatName: "lrc", formatLongName: "LRC lyrics"
      });
      return { ...probe, packetData: probe.packets && new Map(doc.tracks[0]!.samples.map(sample =>
        [`${sample.offset}:${sample.size}`, sample.data])) };
    },
    concat: concatMp4,
    slice: sliceMp4
  };
}
