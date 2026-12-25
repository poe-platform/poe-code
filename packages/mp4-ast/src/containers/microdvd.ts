import { bytesEqual, decodeUtf8, encodeUtf8 } from "../binary.js";
import { buildProbeResultFromDoc, concatMp4, sliceMp4 } from "../mp4.js";
import type { MediaAstPlugin, MediaDocument, MediaSample, ParseMediaOptions } from "../types.js";

function readLine(line: string): { start: number; end: number; text: string } | undefined {
  if (!line.startsWith("{")) return undefined;
  const first = line.indexOf("}");
  if (first < 2 || line[first + 1] !== "{") return undefined;
  const second = line.indexOf("}", first + 2);
  if (second < first + 2) return undefined;
  const startText = line.slice(1, first);
  const endText = line.slice(first + 2, second);
  for (const field of [startText, endText]) {
    if (field === "") continue; // An empty end frame leaves the cue open.
    let offset = 0;
    while (offset < field.length && " \t\r\n\v\f".includes(field[offset]!)) offset++;
    if (field[offset] === "+" || field[offset] === "-") offset++;
    if (offset === field.length) return undefined;
    for (; offset < field.length; offset++) {
      if (field[offset]! < "0" || field[offset]! > "9") return undefined;
    }
  }
  const start = Number(startText);
  const end = endText === "" ? start - 1 : Number(endText);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return undefined;
  return { start, end, text: line.slice(second + 1) };
}

function parseMicrodvd(bytes: Uint8Array, options?: ParseMediaOptions): MediaDocument {
  let timescale = options?.subtitleFrameRate ?? 24000 / 1001;
  let duration = 0;
  let samples: MediaSample[] = [];
  let recordCount = 0;
  for (let offset = 0; offset < bytes.length;) {
    const start = offset;
    while (offset < bytes.length && bytes[offset] !== 10 && bytes[offset] !== 13) offset++;
    const line = decodeUtf8(bytes.subarray(start, offset));
    if (bytes[offset++] === 13 && bytes[offset] === 10) offset++;
    if (line.length > 0) recordCount++;
    const cue = readLine(line);
    if (!cue) continue;
    if (recordCount <= 3 && (cue.start === 0 || cue.start === 1) && (cue.end === 0 || cue.end === 1)) {
      const rate = Number.parseFloat(cue.text);
      if (rate > 3 && rate < 100) {
        timescale = rate;
        continue;
      }
    }
    const data = encodeUtf8(cue.text);
    samples.push({ pts: cue.start, dts: cue.start, cts: 0,
      duration: cue.end - cue.start, data, size: data.length, offset: start,
      isKeyframe: true, sampleDescriptionIndex: 1 });
  }
  samples.sort((a, b) => a.pts - b.pts);
  samples = samples.filter((sample, index) => {
    const previous = samples[index - 1];
    return !previous || sample.pts !== previous.pts || sample.duration !== previous.duration
      || !bytesEqual(sample.data, previous.data);
  });
  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index]!;
    let sampleDuration = sample.duration;
    if (sampleDuration < 0) {
      const next = samples[index + 1];
      if (next) sampleDuration = next.pts - sample.pts;
      else if (options?.decodeSubtitles !== false) {
        // FFmpeg stores decoded subtitle durations as unsigned milliseconds.
        sampleDuration = (-Math.round(-sampleDuration * 1000 / timescale) >>> 0) * timescale / 1000;
      }
    }
    samples[index] = { ...sample, duration: sampleDuration };
    duration = Math.max(duration, sample.pts + sampleDuration);
  }
  return { containerFormat: "microdvd", timescale, duration, durationSeconds: duration / timescale,
    tracks: [{ id: 1, type: "subtitle", handlerType: "sbtl", timescale, duration,
      language: "und", enabled: true, codecDescriptions: [{ formatFourCC: "text", codecName: "microdvd" }], samples }],
    metadata: {}, byteLength: bytes.length };
}

export function microdvdAst(): MediaAstPlugin {
  return {
    id: "microdvd", formatName: "microdvd", formatLongName: "MicroDVD subtitle",
    extensions: ["sub"], mimeTypes: ["text/x-microdvd"], canDemux: true, canMux: true,
    supportedVideoCodecs: [], supportedAudioCodecs: [],
    detect(bytes) {
      return readLine(decodeUtf8(bytes.subarray(0, 4096)).split("\n")[0] ?? "") !== undefined;
    },
    parse: parseMicrodvd,
    serialize(doc) {
      const track = doc.tracks.find(t => t.type === "subtitle");
      if (track?.codecDescriptions.some(c => c.codecName !== "microdvd")) {
        throw new Error("MicroDVD output requires MicroDVD stream copy");
      }
      return encodeUtf8((track?.samples ?? []).map(s =>
        `{${Math.round(s.pts)}}{${s.duration < 0 ? "" : Math.round(s.pts + s.duration)}}${decodeUtf8(s.data)}\n`).join(""));
    },
    probe(bytes, options) {
      return buildProbeResultFromDoc(parseMicrodvd(bytes), bytes.length, options?.filename ?? "input.sub", {
        ...options, formatName: "microdvd", formatLongName: "MicroDVD subtitle"
      });
    },
    concat: concatMp4,
    slice: sliceMp4
  };
}
