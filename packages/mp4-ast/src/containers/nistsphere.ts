import { MediaBudgetTracker, type MediaAstPlugin, type ParseMediaOptions, type MediaProbeSource } from "../types.js";
import { buildProbeResultFromDoc } from "../mp4.js";
import { rawAudioAsts } from "./raw-audio.js";

const raw = rawAudioAsts();
const audioFields = ["channel_count", "sample_count", "sample_rate", "sample_n_bytes",
  "sample_sig_bits", "sample_byte_format", "sample_coding"];

function isWhitespace(byte: number): boolean {
  return byte === 32 || (byte >= 9 && byte <= 13);
}

function parseNistSphere(bytes: Uint8Array, options: ParseMediaOptions = {}, probe = false, size = bytes.length) {
  const budget = options.budget ?? new MediaBudgetTracker(options.limits);
  budget.checkInputBytes(bytes.length);
  const decoder = new TextDecoder();
  const offset = Number(decoder.decode(bytes.subarray(8, 16)).trim());
  if (bytes.length < 16 || !Number.isSafeInteger(offset) || offset < 1024 || offset > bytes.length) {
    throw new Error("Invalid NIST SPHERE header length");
  }
  budget.allocateMemory(offset * 2);
  const fields = new Map<string, string>();
  const tags = new Map<string, { name: string; values: string[] }>();
  let ended = false;
  const header = bytes.subarray(16, offset);
  for (let start = 0; start < header.length;) {
    budget.checkCpu();
    const newline = header.indexOf(10, start);
    const line = header.subarray(start, newline < 0 ? header.length : newline);
    start = newline < 0 ? header.length : newline + 1;
    if (decoder.decode(line).trim() === "end_head") { ended = true; break; }
    const separator = line.indexOf(32);
    let name = decoder.decode(line.subarray(0, separator));
    let typeStart = separator + 1;
    while (typeStart < line.length && isWhitespace(line[typeStart]!)) typeStart++;
    const typeEnd = line.indexOf(32, typeStart);
    const type = decoder.decode(line.subarray(typeStart, typeEnd));
    let valueStart = typeEnd + 1;
    while (valueStart < line.length && isWhitespace(line[valueStart]!)) valueStart++;
    if (separator <= 0 || typeEnd < 0 || (type !== "-i" && type !== "-r" && !type.startsWith("-s"))) {
      throw new Error("Invalid NIST SPHERE header field");
    }
    let value = line.subarray(valueStart);
    if (type.startsWith("-s")) {
      const length = Number(type.slice(2));
      if (!Number.isSafeInteger(length) || length < 0 || length > value.length) {
        throw new Error("Invalid NIST SPHERE string length");
      }
      value = value.subarray(0, length);
    }
    if (audioFields.includes(name)) {
      fields.set(name, decoder.decode(value).trim());
      continue;
    }
    if (probe) {
      // Match %31s %*s %31s: a long key leaves its suffix for the skipped token.
      valueStart = Math.min(separator, 31);
      name = decoder.decode(line.subarray(0, valueStart));
      while (valueStart < line.length && isWhitespace(line[valueStart]!)) valueStart++;
      while (valueStart < line.length && !isWhitespace(line[valueStart]!)) valueStart++;
      while (valueStart < line.length && isWhitespace(line[valueStart]!)) valueStart++;
      value = line.subarray(valueStart);
      let end = 0;
      while (end < value.length && end < 31 && !isWhitespace(value[end]!)) end++;
      value = value.subarray(0, end);
    }
    const text = decoder.decode(value);
    const part = type.startsWith("-s") ? text : text.trim();
    const key = name.toLowerCase();
    const tag = tags.get(key);
    if (tag) {
      tag.name = name;
      tag.values.push(part);
    } else {
      tags.set(key, { name, values: [part] });
    }
  }
  if (!ended) throw new Error("Missing NIST SPHERE end_head");
  const sampleRate = Number(fields.get("sample_rate"));
  const channels = Number(fields.get("channel_count"));
  const order = fields.get("sample_byte_format") ?? "01";
  const bits = fields.has("sample_sig_bits")
    ? Number(fields.get("sample_sig_bits")) : Number(fields.get("sample_n_bytes")) * 8;
  const coding = (fields.get("sample_coding") ?? "pcm").toLowerCase();
  const companded = coding === "alaw" || coding === "ulaw" || coding === "mu-law";
  if (companded ? bits !== 8 || !["1", "01", "10"].includes(order)
    : coding !== "pcm" || bits !== 16 || (order !== "01" && order !== "10")) {
    throw new Error("Unsupported NIST SPHERE audio encoding (requires PCM16, A-law or mu-law)");
  }
  const duration = fields.has("sample_count") ? Number(fields.get("sample_count"))
    : Math.floor((size - offset) / (channels * bits / 8));
  if (!Number.isSafeInteger(duration) || duration < 0) throw new Error("Invalid NIST SPHERE sample count");
  budget.checkDuration(duration / sampleRate);
  const format = companded ? coding === "alaw" ? "alaw" : "mulaw" : order === "01" ? "s16le" : "s16be";
  const doc = raw.find(plugin => plugin.id === format)!.parse(bytes.subarray(offset),
    { ...options, budget, sampleRate, channels });
  const custom = Object.fromEntries(Array.from(tags.values(), ({ name, values }) => {
    budget.checkCpu();
    return [name, values.join("")];
  }));
  return { ...doc, containerFormat: "nistsphere", byteLength: size,
    duration, durationSeconds: duration / sampleRate, metadata: { custom },
    tracks: doc.tracks.map(track => ({ ...track, duration,
      samples: track.samples.map(sample => ({ ...sample, offset: sample.data.byteOffset - bytes.byteOffset }))
    })) };
}

/** Probe the header using the complete file size, without reading audio samples. */
export async function probeNistSphereMetadata(source: MediaProbeSource, options: ParseMediaOptions = {}) {
  const budget = options.budget ?? new MediaBudgetTracker(options.limits);
  budget.checkInputBytes(source.size);
  const prefix = await source.read(0, Math.min(16, source.size));
  const headerSize = Number(new TextDecoder().decode(prefix.subarray(8, 16)).trim());
  if (prefix.length < 16 || !Number.isSafeInteger(headerSize) || headerSize < 1024 || headerSize > source.size) {
    throw new Error("Invalid NIST SPHERE header length");
  }
  const doc = parseNistSphere(await source.read(0, headerSize),
    { ...options, budget, decodeAudio: false }, true, source.size);
  const result = buildProbeResultFromDoc(doc, source.size, options.filename,
    { ...options, budget, formatName: "nistsphere", formatLongName: "NIST SPeech HEader REsources" });
  const stream = result.streams[0]!;
  const sampleRate = Number(stream.sample_rate);
  const frameBytes = stream.channels! * stream.bits_per_sample! / 8;
  const payloadBytes = source.size - headerSize;
  const packetFrames = 2 ** Math.floor(Math.log2(Math.max(1, Math.min(
    Math.floor(sampleRate / 10), Math.floor(0x7fffffff / frameBytes)
  ))));
  budget.checkDuration(Math.floor(payloadBytes / frameBytes) / sampleRate);
  budget.checkSamples(Math.ceil(payloadBytes / (packetFrames * frameBytes)));
  const duration = Number(stream.duration_ts) / sampleRate;
  return { ...result,
    streams: [{ ...stream, bit_rate: duration > 0 ? String(Math.round((source.size - headerSize) * 8 / duration)) : "0" }]
  };
}

export function nistSphereAst(): MediaAstPlugin {
  return {
    id: "nistsphere", formatName: "nistsphere", formatLongName: "NIST SPeech HEader REsources",
    extensions: ["sph"], mimeTypes: [], canDemux: true, canMux: false,
    supportedVideoCodecs: [], supportedAudioCodecs: ["pcm_s16le", "pcm_s16be", "pcm_alaw", "pcm_mulaw"],
    detect: bytes => new TextDecoder().decode(bytes.subarray(0, 8)) === "NIST_1A\n",
    parse: parseNistSphere,
    probe(bytes, options = {}) {
      const doc = parseNistSphere(bytes, { ...options, decodeAudio: false }, true);
      return buildProbeResultFromDoc(doc, bytes.length, options.filename,
        { ...options, formatName: "nistsphere", formatLongName: "NIST SPeech HEader REsources" });
    },
    serialize() { throw new Error("NIST SPHERE output is not supported"); }
  };
}
