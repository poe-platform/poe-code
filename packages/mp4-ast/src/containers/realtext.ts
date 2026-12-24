import { Parser } from "htmlparser2";
import { decodeLatin1, decodeUtf8, encodeUtf8 } from "../binary.js";
import { buildProbeResultFromDoc } from "../mp4.js";
import type { MediaAstPlugin, MediaDocument, MediaSample, ParseMediaOptions } from "../types.js";

function timeCs(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parts = (value.endsWith("s") ? value.slice(0, -1) : value).split(":");
  if (parts.length > 3) return undefined;
  let cs = 0;
  for (const [index, part] of parts.entries()) {
    const digits = index === parts.length - 1 ? part.split(".") : [part];
    if (digits.length > 2 || !digits.every(digit => digit.length > 0 &&
      [...digit].every(char => char >= "0" && char <= "9"))) return undefined;
    // RealText stores the field after the dot as a centisecond count.
    cs = cs * 60 + Number(digits[0]) * 100 + Number(digits[1] ?? "0");
  }
  return Number.isSafeInteger(cs) ? cs : undefined;
}

function parseRealtext(bytes: Uint8Array, options?: ParseMediaOptions): MediaDocument {
  const raw = options?.decodeSubtitles === false;
  // A single-byte view keeps parser indices aligned with the original payload.
  const source = raw ? decodeLatin1(bytes) : decodeUtf8(bytes);
  const samples: MediaSample[] = [];
  let start: number | undefined = raw ? 0 : undefined;
  let packetStart = 0;
  let timed = false;
  let end: number | undefined;
  let windowDuration = 6000;
  let text = "";
  let previousWasSpace = true;
  const flush = (trailingSeparator = false, boundary = source.length) => {
    if (raw) {
      if (start !== undefined && boundary > packetStart) {
        const data = bytes.subarray(packetStart, boundary);
        const duration = timed ? end !== undefined && end > start ? end - start : windowDuration : 0;
        samples.push({ pts: start, dts: start, cts: 0, duration,
          data, size: data.length, offset: timed ? packetStart : -1, isKeyframe: true, sampleDescriptionIndex: 1 });
      }
      packetStart = boundary;
      return;
    }
    const caption = text.trim();
    if (start !== undefined && caption) {
      const data = encodeUtf8(caption + (trailingSeparator ? " " : ""));
      const duration = end !== undefined && end > start ? end - start : windowDuration;
      samples.push({ pts: start, dts: start, cts: 0, duration,
        data, size: data.length, offset: 0, isKeyframe: true, sampleDescriptionIndex: 1 });
    }
    text = "";
    previousWasSpace = true;
  };
  const parser = new Parser({
    onopentag(name, attributes) {
      if (name === "window") {
        if (raw) {
          flush(false, parser.startIndex);
          packetStart = parser.endIndex + 1;
        }
        windowDuration = timeCs(attributes.duration) ?? 6000;
      } else if (name === "time") {
        flush(false, parser.startIndex);
        timed = true;
        start = timeCs(attributes.begin ?? "0");
        end = timeCs(attributes.end);
      } else if (!raw && name === "br") {
        // FFmpeg recognizes only the compact spellings as dialogue breaks.
        const tag = source.slice(parser.startIndex, parser.endIndex + 1).toLowerCase();
        if (tag === "<br>" || tag === "<br/>") text += "\n";
      }
    },
    ontext(value) {
      if (raw || start === undefined) return;
      for (const char of value) {
        const isSpace = " \t\r\n\f\v".includes(char);
        if (!isSpace || !previousWasSpace) text += isSpace ? " " : char;
        previousWasSpace = isSpace;
      }
    },
    onclosetag(name, isImplied) {
      if (!raw && name === "window") {
        // FFmpeg retains one separator from whitespace after the closing window.
        flush(!isImplied && source[parser.endIndex + 1]?.trim() === "");
        start = undefined;
      }
    }
  }, { recognizeSelfClosing: true, decodeEntities: false });
  parser.end(source);
  flush();
  samples.sort((a, b) => a.pts - b.pts);
  const duration = samples.reduce((last, sample) => Math.max(last, sample.pts + sample.duration), 0);
  return { containerFormat: "realtext", timescale: 100, duration, durationSeconds: duration / 100,
    tracks: [{ id: 1, type: "subtitle", handlerType: "sbtl", timescale: 100, duration,
      language: "und", enabled: true, codecDescriptions: [{ formatFourCC: "text", codecName: raw ? "realtext" : "text" }], samples }],
    metadata: {}, byteLength: bytes.length };
}

export function realtextAst(): MediaAstPlugin {
  return {
    id: "realtext", formatName: "realtext", formatLongName: "RealText subtitle",
    extensions: ["rt"], mimeTypes: ["text/vnd.rn-realtext"], canDemux: true, canMux: false,
    supportedVideoCodecs: [], supportedAudioCodecs: [],
    detect(bytes) {
      const text = decodeUtf8(bytes.subarray(0, 4096)).trimStart().toLowerCase();
      return text.startsWith("<window>") || text.startsWith("<window ");
    },
    parse: parseRealtext,
    serialize() {
      throw new Error("RealText output is not supported");
    },
    probe(bytes, options) {
      const doc = parseRealtext(bytes, { decodeSubtitles: false });
      const samples = doc.tracks[0]!.samples;
      const probeOptions = { ...options, formatName: "realtext", formatLongName: "RealText subtitle" };
      const probe = buildProbeResultFromDoc(doc,
        bytes.length, options?.filename ?? "input.rt", probeOptions);
      return { ...probe,
        packets: probe.packets?.map(packet => packet.duration === 0
          ? { ...packet, duration: undefined, duration_time: undefined } : packet),
        packetData: probe.packets && new Map(probe.packets.map((packet, index) =>
          [`${packet.pos}:${packet.size}`, samples[index]!.data])),
        frames: options?.showFrames ? buildProbeResultFromDoc(parseRealtext(bytes), bytes.length,
          options?.filename ?? "input.rt", { ...probeOptions, showPackets: false }).frames : undefined
      };
    }
  };
}
