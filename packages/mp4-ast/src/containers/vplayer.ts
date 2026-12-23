import { decodeUtf8, encodeUtf8 } from "../binary.js";
import { buildProbeResultFromDoc } from "../mp4.js";
import type { MediaAstPlugin, MediaDocument, MediaSample, ParseMediaOptions } from "../types.js";

function readLine(line: string): { start: number; text: string; offset: number } | undefined {
  let offset = 0;
  let seconds = 0;
  for (let field = 0; field < 3; field++) {
    let end = offset;
    while (end < line.length && line[end]! >= "0" && line[end]! <= "9") end++;
    if (end === offset) return undefined;
    const separator = line[end];
    if (separator !== ":" && !(field === 2 && (separator === " " || separator === "="))) return undefined;
    seconds = seconds * 60 + Number(line.slice(offset, end));
    offset = end + 1;
  }
  const start = seconds * 100;
  if (!Number.isSafeInteger(start)) return undefined;
  return { start, text: line.slice(offset), offset };
}

function parseVplayer(bytes: Uint8Array, options?: ParseMediaOptions): MediaDocument {
  const samples: MediaSample[] = [];
  const rawPackets = options?.decodeSubtitles === false;
  let pending = false;
  for (let offset = 0; offset < bytes.length;) {
    const start = offset;
    const newline = bytes.indexOf(10, start);
    offset = newline < 0 ? bytes.length : newline + 1;
    const end = newline < 0 ? bytes.length : newline;
    const raw = bytes.subarray(start, end > start && bytes[end - 1] === 13 ? end - 1 : end);
    const cue = readLine(decodeUtf8(raw));
    if (!cue) continue;
    const previous = samples.at(-1);
    if (pending && previous) {
      samples[samples.length - 1] = { ...previous, duration: Math.max(0, cue.start - previous.pts) };
    }
    // Empty timed lines are demux packets, but only close decoded captions.
    pending = rawPackets || cue.text.length > 0;
    if (!pending) continue;
    const data = rawPackets
      ? raw.subarray(cue.offset) : encodeUtf8(cue.text.replaceAll("|", "\n"));
    samples.push({ pts: cue.start, dts: cue.start, cts: 0, duration: rawPackets ? -1 : 0,
      data, size: data.length, offset: start, isKeyframe: true, sampleDescriptionIndex: 1 });
  }
  const duration = samples.reduce((end, sample) => Math.max(end, sample.pts + sample.duration), 0);
  return { containerFormat: "vplayer", timescale: 100, duration, durationSeconds: duration / 100,
    tracks: [{ id: 1, type: "subtitle", handlerType: "sbtl", timescale: 100, duration,
      language: "und", enabled: true, codecDescriptions: [{ formatFourCC: "text", codecName: "vplayer" }], samples }],
    metadata: {}, byteLength: bytes.length };
}

export function vplayerAst(): MediaAstPlugin {
  return {
    id: "vplayer", formatName: "vplayer", formatLongName: "VPlayer subtitle",
    extensions: [], mimeTypes: [], canDemux: true, canMux: false,
    supportedVideoCodecs: [], supportedAudioCodecs: [],
    detect(bytes) {
      const cue = readLine(decodeUtf8(bytes.subarray(0, 4096)).split("\n")[0] ?? "");
      // Native VPlayer probing excludes a digit after the third colon.
      return cue !== undefined && cue.text.length > 0 && !(cue.text[0]! >= "0" && cue.text[0]! <= "9");
    },
    parse: parseVplayer,
    serialize() {
      throw new Error("VPlayer output is not supported");
    },
    probe(bytes, options) {
      const doc = parseVplayer(bytes, { decodeSubtitles: false });
      const probeOptions = { ...options, formatName: "vplayer", formatLongName: "VPlayer subtitle" };
      const probe = buildProbeResultFromDoc(doc, bytes.length, options?.filename ?? "input.txt", probeOptions);
      return { ...probe, packetData: probe.packets && new Map(doc.tracks[0]!.samples.map(sample =>
        [`${sample.offset}:${sample.size}`, sample.data])),
        frames: options?.showFrames ? buildProbeResultFromDoc(parseVplayer(bytes), bytes.length,
          options?.filename ?? "input.txt", { ...probeOptions, showPackets: false }).frames : undefined
      };
    }
  };
}
