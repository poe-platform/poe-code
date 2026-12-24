import { decodeUtf8, encodeUtf8 } from "../binary.js";
import { buildProbeResultFromDoc } from "../mp4.js";
import type { MediaAstPlugin, MediaDocument, MediaSample, ParseMediaOptions } from "../types.js";

function readTimestamp(line: string): number | undefined {
  const hourEnd = line.length - 7;
  if ((line.length !== 9 && line.length !== 10) || line[0] !== "[" || line.at(-1) !== "]"
    || line[hourEnd] !== ":" || line[hourEnd + 3] !== ":") return undefined;
  const parts = [line.slice(1, hourEnd), line.slice(hourEnd + 1, hourEnd + 3), line.slice(hourEnd + 4, -1)];
  if (!parts.every(part => [...part].every(char => char >= "0" && char <= "9"))) return undefined;
  return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
}

function parseSubviewer1(bytes: Uint8Array, options?: ParseMediaOptions): MediaDocument {
  const timescale = 1;
  const samples: MediaSample[] = [];
  let start: number | undefined;
  let lines: string[] = [];
  let packet: Uint8Array | undefined;
  let packetOffset = 0;
  const flush = (end: number) => {
    while (lines.at(-1) === "") lines.pop();
    const data = options?.decodeSubtitles === false ? packet : lines.length ? encodeUtf8(lines.join("\n")) : undefined;
    if (start !== undefined && data) {
      samples.push({ pts: start, dts: start, cts: 0, duration: Math.max(0, end - start),
        data, size: data.length, offset: packetOffset, isKeyframe: true, sampleDescriptionIndex: 1 });
    }
    lines = [];
    packet = undefined;
  };
  for (let offset = 0; offset < bytes.length;) {
    const lineStart = offset;
    while (offset < bytes.length && bytes[offset] !== 10 && bytes[offset] !== 13 && bytes[offset] !== 0) offset++;
    const lineEnd = offset;
    if (offset < bytes.length) {
      const terminator = bytes[offset++];
      if (terminator === 13 && bytes[offset] === 10) offset++;
    }
    const line = decodeUtf8(bytes.subarray(lineStart, lineEnd));
    const timestamp = readTimestamp(line);
    if (timestamp !== undefined) {
      flush(timestamp);
      start = timestamp;
      packetOffset = offset;
    } else if (start !== undefined) {
      if (options?.decodeSubtitles === false && lineStart === packetOffset && lineEnd > lineStart) {
        // ff_get_line retains one CR/LF byte, then SubViewer replaces it with NUL.
        // Its 4096-byte buffer leaves one byte for the unqueued string terminator.
        const end = Math.min(lineEnd + (lineEnd < bytes.length && bytes[lineEnd] !== 0 ? 1 : 0), lineStart + 4095);
        packet = bytes.slice(lineStart, end);
        if (end > lineEnd) packet[packet.length - 1] = 0;
      }
      lines.push(line);
    }
  }
  flush(start ?? 0);
  const duration = samples.reduce((end, sample) => Math.max(end, sample.pts + sample.duration), 0);
  return { containerFormat: "subviewer1", timescale, duration, durationSeconds: duration / timescale,
    tracks: [{ id: 1, type: "subtitle", handlerType: "sbtl", timescale, duration,
      language: "und", enabled: true, codecDescriptions: [{ formatFourCC: "text", codecName: "subviewer1" }], samples }],
    metadata: {}, byteLength: bytes.length };
}

export function subviewer1Ast(): MediaAstPlugin {
  return {
    id: "subviewer1", formatName: "subviewer1", formatLongName: "SubViewer v1 subtitle",
    extensions: [], mimeTypes: [], canDemux: true, canMux: false,
    supportedVideoCodecs: [], supportedAudioCodecs: [],
    detect(bytes) {
      return decodeUtf8(bytes.subarray(0, 4096)).trimStart().startsWith("******** START SCRIPT ********");
    },
    parse: parseSubviewer1,
    serialize() { throw new Error("SubViewer v1 output is not supported"); },
    probe(bytes, options) {
      const doc = parseSubviewer1(bytes, { decodeSubtitles: false });
      const probeOptions = { ...options, formatName: "subviewer1", formatLongName: "SubViewer v1 subtitle" };
      const probe = buildProbeResultFromDoc(doc, bytes.length, options?.filename ?? "input.sub", probeOptions);
      return { ...probe, packetData: probe.packets && new Map(doc.tracks[0]!.samples.map(sample =>
        [`${sample.offset}:${sample.size}`, sample.data])),
        frames: options?.showFrames ? buildProbeResultFromDoc(parseSubviewer1(bytes), bytes.length,
          options?.filename ?? "input.sub", { ...probeOptions, showPackets: false }).frames : undefined
      };
    }
  };
}
