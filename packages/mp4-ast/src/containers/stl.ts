import { decodeLatin1, decodeUtf8, encodeUtf8 } from "../binary.js";
import { buildProbeResultFromDoc } from "../mp4.js";
import type { MediaAstPlugin, MediaDocument, MediaSample, ParseMediaOptions } from "../types.js";

function readClock(clock: string): number | undefined {
  const fields = clock.trim().split(":");
  if (fields.length !== 4 || fields.some(field => !field || ![...field].every(char => char >= "0" && char <= "9"))) return undefined;
  const [hours, minutes, seconds, hundredths] = fields.map(Number);
  const time = ((hours! * 60 + minutes!) * 60 + seconds!) * 100 + hundredths!;
  return Number.isSafeInteger(time) ? time : undefined;
}

function readLine(line: string): { start: number; end: number; text: string } | undefined {
  const first = line.indexOf(",");
  const second = line.indexOf(",", first + 1);
  if (first < 0 || second < 0) return undefined;
  const start = readClock(line.slice(0, first));
  const end = readClock(line.slice(first + 1, second));
  if (start === undefined || end === undefined || end < start) return undefined;
  return { start, end, text: line.slice(second + 1) };
}

function parseStl(bytes: Uint8Array, options?: ParseMediaOptions): MediaDocument {
  const raw = options?.decodeSubtitles === false;
  const timescale = 100;
  let duration = 0;
  const samples: MediaSample[] = [];
  // A single-byte view keeps raw packet slices aligned with the source bytes.
  const source = raw ? decodeLatin1(bytes) : decodeUtf8(bytes);
  let offset = 0;
  for (const sourceLine of source.split("\n")) {
    const lineOffset = offset;
    offset += sourceLine.length + 1;
    const line = sourceLine.endsWith("\r") ? sourceLine.slice(0, -1) : sourceLine;
    const cue = readLine(line);
    if (!cue) continue;
    const data = raw
      ? bytes.subarray(lineOffset + line.length - cue.text.length, lineOffset + line.length)
      : encodeUtf8(cue.text.replaceAll("|", "\n"));
    samples.push({ pts: cue.start, dts: cue.start, cts: 0,
      duration: cue.end - cue.start, data, size: data.length, offset: raw ? lineOffset : 0,
      isKeyframe: true, sampleDescriptionIndex: 1 });
    duration = Math.max(duration, cue.end);
  }
  return { containerFormat: "stl", timescale, duration, durationSeconds: duration / timescale,
    tracks: [{ id: 1, type: "subtitle", handlerType: "sbtl", timescale, duration,
      language: "und", enabled: true, codecDescriptions: [{ formatFourCC: "text", codecName: "stl" }], samples }],
    metadata: {}, byteLength: bytes.length };
}

export function stlAst(): MediaAstPlugin {
  return {
    id: "stl", formatName: "stl", formatLongName: "Spruce STL subtitle",
    extensions: [], mimeTypes: [], canDemux: true, canMux: false,
    supportedVideoCodecs: [], supportedAudioCodecs: [],
    detect(bytes) {
      for (const line of decodeUtf8(bytes.subarray(0, 4096)).replaceAll("\r", "\n").split("\n")) {
        if (!line.trim() || line.startsWith("$") || line.startsWith("//")) continue;
        const cue = readLine(line);
        return cue !== undefined && cue.text.trim().length > 0;
      }
      return false;
    },
    parse: parseStl,
    serialize() {
      throw new Error("Spruce STL output is not supported");
    },
    probe(bytes, options) {
      const doc = parseStl(bytes, { decodeSubtitles: false });
      const probe = buildProbeResultFromDoc(doc, bytes.length, options?.filename ?? "input.txt", {
        ...options, formatName: "stl", formatLongName: "Spruce STL subtitle"
      });
      return { ...probe, packetData: probe.packets && new Map(probe.packets.map((packet, index) =>
        [`${packet.pos}:${packet.size}`, doc.tracks[0]!.samples[index]!.data])) };
    }
  };
}
