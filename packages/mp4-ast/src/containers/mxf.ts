import { buildProbeResultFromDoc } from "../mp4.js";
import { MediaBudgetTracker, type MediaAstPlugin, type MediaCodecDescription, type MediaDocument, type MediaSample, type MediaTrack, type ParseMediaOptions } from "../types.js";

const partitionKey = [6, 14, 43, 52, 2, 5, 1, 1, 13, 1, 2, 1, 1, 2];
const essenceKey = [6, 14, 43, 52, 1, 2, 1, 1, 13, 1, 3, 1];
const metadataKey = [6, 14, 43, 52, 2, 83, 1, 1, 13, 1, 1, 1, 1, 1];
const hex = (data: Uint8Array): string => Array.from(data, byte => byte.toString(16).padStart(2, "0")).join("");
type Fields = Map<number, Uint8Array>;

function headerOffset(bytes: Uint8Array): number {
  // SMPTE 377 permits up to 64 KiB of run-in before the header partition.
  for (let i = 0; i <= Math.min(65535, bytes.length - 16); i++) {
    if (partitionKey.every((byte, j) => bytes[i + j] === byte)) return i;
  }
  return -1;
}

function parseMxf(bytes: Uint8Array, options: ParseMediaOptions = {}): MediaDocument {
  const budget = options.budget ?? new MediaBudgetTracker(options.limits);
  budget.checkInputBytes(bytes.length);
  const start = headerOffset(bytes);
  if (start < 0) throw new Error("Invalid MXF header partition");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bounds = (offset: number, length: number, end = bytes.length): void => {
    if (!Number.isSafeInteger(length) || length < 0 || offset < 0 || length > end - offset) throw new Error("Invalid MXF data bounds");
  };
  function* klvs() {
    for (let offset = start; offset < bytes.length;) {
      budget.checkCpu();
      bounds(offset, 17);
      const keyOffset = offset;
      const key = bytes.subarray(offset, offset + 16);
      if (key[0] !== 6 || key[1] !== 14 || key[2] !== 43 || key[3] !== 52) throw new Error("Invalid MXF KLV key");
      offset += 16;
      let length = bytes[offset++]!;
      if (length & 128) {
        const count = length & 127;
        if (!count || count > 8) throw new Error("Invalid MXF BER length");
        bounds(offset, count);
        length = 0;
        for (let i = 0; i < count; i++) length = length * 256 + bytes[offset++]!;
      }
      bounds(offset, length);
      yield { key, keyOffset, offset, length };
      offset += length;
    }
  }
  const sets = new Map<string, { kind: number; fields: Fields }>();
  for (const klv of klvs()) {
    if (!metadataKey.every((byte, i) => klv.key[i] === byte)) continue;
    const fields: Fields = new Map();
    const end = klv.offset + klv.length;
    for (let offset = klv.offset; offset < end;) {
      budget.checkCpu();
      bounds(offset, 4, end);
      const tag = view.getUint16(offset), length = view.getUint16(offset + 2);
      offset += 4;
      bounds(offset, length, end);
      budget.allocateMemory(32);
      fields.set(tag, bytes.subarray(offset, offset + length));
      offset += length;
    }
    const id = fields.get(0x3c0a);
    if (id?.length === 16) sets.set(hex(id), { kind: klv.key[14]!, fields });
  }
  const integer = (fields: Fields, tag: number, fallback = 0): number => {
    const data = fields.get(tag);
    if (!data) return fallback;
    if (![1, 2, 4, 8].includes(data.length)) throw new Error("Invalid MXF integer field");
    let value = 0;
    for (const byte of data) value = value * 256 + byte;
    if (!Number.isSafeInteger(value)) throw new Error("Invalid MXF integer");
    return value;
  };
  const rational = (fields: Fields, tag: number): [number, number] => {
    const data = fields.get(tag);
    if (!data || data.length !== 8) throw new Error("Missing MXF edit or sample rate");
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const numerator = view.getUint32(0), denominator = view.getUint32(4);
    if (!numerator || !denominator) throw new Error("Invalid MXF rate");
    return [numerator, denominator];
  };
  const references = (fields: Fields, tag: number): string[] => {
    const data = fields.get(tag);
    if (!data) return [];
    bounds(0, 8, data.length);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const count = view.getUint32(0), size = view.getUint32(4);
    if (size !== 16) throw new Error("Invalid MXF reference size");
    bounds(8, count * size, data.length);
    return Array.from({ length: count }, (_, i) => hex(data.subarray(8 + i * 16, 24 + i * 16)));
  };
  const streams = new Map<string, { track: MediaTrack; samples: MediaSample[]; frameTicks: number; decodeDelay: number }>();
  for (const source of sets.values()) {
    if (source.kind !== 0x37) continue;
    const descriptorId = source.fields.get(0x4701);
    const descriptor = descriptorId && sets.get(hex(descriptorId));
    if (!descriptor) continue;
    const descriptors = descriptor.kind === 0x44
      ? references(descriptor.fields, 0x3f01).map(id => sets.get(id)).filter(value => value !== undefined) : [descriptor];
    for (const id of references(source.fields, 0x4403)) {
      const sourceTrack = sets.get(id);
      if (!sourceTrack) continue;
      const number = sourceTrack.fields.get(0x4804);
      if (!number || number.length !== 4 || number.every(byte => byte === 0)) continue;
      const trackId = integer(sourceTrack.fields, 0x4801);
      const descriptor = descriptors.find(desc => integer(desc.fields, 0x3006, trackId) === trackId);
      if (!descriptor || streams.has(hex(number))) continue;
      const fields = descriptor.fields, audio = fields.has(0x3d03);
      const [rate, denominator] = rational(sourceTrack.fields, 0x4b01);
      const codec = fields.get(audio ? 0x3d06 : 0x3201);
      // The registry-version byte of a SMPTE universal label is not part of
      // codec identity. The following bytes identify the essence coding family.
      const coding = codec ? hex(codec.subarray(8)) : "";
      const bits = integer(fields, 0x3d01, 16);
      let codecName = "";
      if (audio) {
        if (!codec || coding.startsWith("0402020100") || coding.startsWith("040202017f") || coding.startsWith("040202017e")) {
          codecName = `pcm_s${bits}${coding.startsWith("040202017e") ? "be" : "le"}`;
        } else if (coding.startsWith("04020202030101")) codecName = "pcm_alaw";
        else if (coding.startsWith("04020202030201")) codecName = "ac3";
        else if (coding.startsWith("04020202030205")) codecName = "mp2";
        else if (["040202020303", "040202020403", "040202020404"].some(prefix => coding.startsWith(prefix))) codecName = "aac";
      } else {
        const families: Record<string, string> = {
          "040102020101": "mpeg2video", "040102020102": "mpeg2video", "040102020103": "mpeg2video", "040102020104": "mpeg2video",
          "040102020120": "mpeg4", "040102020131": "h264", "040102020132": "h264",
          "0401020202": "dvvideo", "040102020301": "jpeg2000", "040102020302": "dnxhd", "0401020271": "dnxhd",
          "040102020306": "prores", "040102020309": "ffv1", "0401020204": "vc1", "04010201": "rawvideo"
        };
        codecName = Object.entries(families).find(([prefix]) => coding.startsWith(prefix))?.[1] ?? "";
      }
      const [audioRate, audioDenominator] = audio ? rational(fields, 0x3d03) : [0, 1];
      if (audioRate % audioDenominator) throw new Error("Invalid MXF audio sample rate");
      const sampleRate = audioRate / audioDenominator;
      const width = integer(fields, 0x3209, integer(fields, 0x3203));
      const height = integer(fields, 0x3208, integer(fields, 0x3202));
      const channels = integer(fields, 0x3d07);
      if (audio ? !channels : !width || !height) throw new Error("Invalid MXF stream dimensions");
      const description: MediaCodecDescription = { formatFourCC: "\0\0\0\0", codecName,
        width: audio ? undefined : width, height: audio ? undefined : height,
        sampleRate: audio ? sampleRate : undefined, channels: audio ? channels : undefined, bitsPerSample: audio ? bits : undefined };
      budget.checkStreams(streams.size + 1);
      const samples: MediaSample[] = [];
      streams.set(hex(number), { samples, decodeDelay: 0, frameTicks: audio ? sampleRate * denominator / rate : denominator,
        track: { id: trackId, type: audio ? "audio" : "video", handlerType: audio ? "soun" : "vide", timescale: audio ? sampleRate : rate,
          duration: 0, language: "und", enabled: true, width: description.width, height: description.height, codecDescriptions: [description], samples } });
    }
  }
  if (!streams.size) throw new Error("Missing MXF essence descriptors");
  for (const klv of klvs()) {
    if (!essenceKey.every((byte, i) => klv.key[i] === byte)) continue;
    const stream = streams.get(hex(klv.key.subarray(12)));
    if (!stream) continue;
    const desc = stream.track.codecDescriptions[0]!;
    const duration = desc.codecName.startsWith("pcm_") ? klv.length / (desc.channels! * desc.bitsPerSample! / 8) : stream.frameTicks;
    const data = bytes.subarray(klv.offset, klv.offset + klv.length);
    if (desc.codecName === "mpeg2video") {
      // The sequence extension carries low_delay even for all-I streams.
      // Retain it when subsequent edit units omit the sequence header.
      for (let i = 0; i + 3 < data.length; i++) {
        if (i % 4096 === 0) budget.checkCpu();
        if (data[i] !== 0 || data[i + 1] !== 0 || data[i + 2] !== 1) continue;
        const code = data[i + 3]!;
        if (code <= 0xaf) break; // Picture or slice: sequence headers are complete.
        if (code === 0xb5 && i + 9 < data.length && data[i + 4]! >>> 4 === 1) {
          stream.decodeDelay = data[i + 9]! & 0x80 ? 0 : stream.frameTicks;
        }
      }
    }
    const previous = stream.samples.at(-1);
    const pts = previous ? previous.pts + previous.duration : 0;
    budget.checkSamples(stream.samples.length + 1);
    budget.checkDuration((pts + duration) / stream.track.timescale);
    stream.samples.push({ data, size: klv.length, offset: klv.keyOffset,
      pts, dts: pts - stream.decodeDelay, cts: stream.decodeDelay, duration, isKeyframe: true, sampleDescriptionIndex: 1 });
  }
  const tracks = [...streams.values()].map(({ track, samples }) => ({ ...track, duration: samples.reduce((sum, sample) => sum + sample.duration, 0) }));
  const durationSeconds = Math.max(...tracks.map(track => track.duration / track.timescale));
  return { containerFormat: "mxf", timescale: 1000, duration: durationSeconds * 1000, durationSeconds, byteLength: bytes.length, metadata: {}, tracks };
}

export function mxfAst(): MediaAstPlugin {
  return {
    id: "mxf", formatName: "mxf", formatLongName: "MXF (Material eXchange Format)", extensions: ["mxf"], mimeTypes: ["application/mxf"],
    canDemux: true, canMux: false, supportedVideoCodecs: ["mpeg2video", "mpeg4", "h264", "dvvideo", "jpeg2000", "dnxhd", "prores", "ffv1", "vc1", "rawvideo"],
    supportedAudioCodecs: ["pcm_s16le", "pcm_s24le", "pcm_s32le", "pcm_s16be", "pcm_s24be", "pcm_s32be", "pcm_alaw", "ac3", "mp2", "aac"],
    detect: bytes => headerOffset(bytes) >= 0,
    parse: parseMxf,
    probe(bytes, options = {}) {
      options = { ...options, budget: options.budget ?? new MediaBudgetTracker(options.limits) };
      const document = parseMxf(bytes, options);
      const result = buildProbeResultFromDoc(document, bytes.length, options.filename,
        { ...options, formatName: "mxf", formatLongName: "MXF (Material eXchange Format)" });
      if (!options.showPackets) return result;
      // Packet positions identify the KLV key; data and hashes use only its value.
      const packetData = new Map<string, Uint8Array>();
      for (const [index, track] of document.tracks.entries()) {
        for (const sample of track.samples) {
          options.budget?.checkCpu();
          options.budget?.allocateMemory(64);
          packetData.set(`${index}:${sample.offset}:${sample.size}`, sample.data);
        }
      }
      return { ...result, packetData };
    },
    serialize() { throw new Error("MXF serialization is not supported"); }
  };
}
