import { type MediaAstPlugin, type MediaDocument, type MediaSample, type ParseMediaOptions, MediaBudgetTracker } from "../types.js";
import { buildProbeResultFromDoc } from "../mp4.js";
import { decodeG722, encodeG722 } from "./g722.js";
import { decodeG726, encodeG726 } from "./au-g726.js";
import { rawAudioAsts } from "./raw-audio.js";

const encodings = new Map([[1, "mulaw"], [2, "s8"], [3, "s16be"], [4, "s24be"],
  [5, "s32be"], [6, "f32be"], [7, "f64be"], [27, "alaw"]]);
const adpcmEncodings = new Map([
  [23, { codec: "adpcm_g726le", bits: 4 as const }], [24, { codec: "adpcm_g722", bits: 4 as const }],
  [25, { codec: "adpcm_g726le", bits: 3 as const }], [26, { codec: "adpcm_g726le", bits: 5 as const }],
  [0x37323632, { codec: "adpcm_g726le", bits: 2 as const }]
]);
const raw = rawAudioAsts();

function parseAu(bytes: Uint8Array, options: ParseMediaOptions = {}) {
  const budget = options.budget ?? new MediaBudgetTracker(options.limits);
  budget.checkInputBytes(bytes.length);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 24 || view.getUint32(0) !== 0x2e736e64) throw new Error("Invalid AU header");
  let offset = view.getInt32(4);
  const size = view.getUint32(8);
  const format = encodings.get(view.getUint32(12));
  const adpcm = adpcmEncodings.get(view.getUint32(12));
  if (!format && !adpcm) throw new Error("Unsupported AU audio encoding");
  if (offset === 0 || offset > bytes.length) {
    throw new Error("Invalid AU data bounds");
  }
  // FFmpeg treats the offset as signed and never seeks backwards into the header.
  offset = Math.max(24, offset);
  const sampleRate = view.getUint32(16), channels = view.getUint32(20);
  if (sampleRate > 0x7fffffff) throw new Error("Invalid AU sample rate");
  let doc: MediaDocument;
  if (adpcm) {
    if (!sampleRate || !channels || channels > 65535) throw new Error("Invalid AU sample rate or channel count");
    if (options.decodeAudio !== false && adpcm.codec === "adpcm_g726le" && channels !== 1) throw new Error("G.726 requires a mono channel count");
    const data = bytes.subarray(offset, size === 0 && options.decodeAudio !== false ? offset : bytes.length);
    const frames = Math.floor(data.length * 8 / (channels * adpcm.bits));
    budget.checkStreams(1);
    // Match the AU block alignment and read size in FFmpeg c2b38619c0.
    const blockBytes = adpcm.codec === "adpcm_g726le" && adpcm.bits !== 2
      ? adpcm.bits : Math.max(1, Math.floor(channels * adpcm.bits / 8));
    const packetBytes = Math.max(1, Math.min(1024, Math.floor(sampleRate / 25))) * blockBytes;
    budget.checkSamples(Math.ceil(data.length / packetBytes));
    budget.checkDuration((adpcm.codec === "adpcm_g722" && options.decodeAudio !== false ? data.length * 2 : frames) / sampleRate);
    const samples: MediaSample[] = [];
    let dts = 0;
    for (let start = 0; start < data.length; start += packetBytes) {
      budget.checkCpu();
      const packet = data.subarray(start, start + packetBytes);
      const duration = Math.floor(packet.length * 8 / (channels * adpcm.bits));
      samples.push({ data: packet, size: packet.length, dts, pts: dts, cts: 0,
        duration, isKeyframe: true, sampleDescriptionIndex: 1 });
      dts += duration;
    }
    doc = {
      containerFormat: "au", timescale: sampleRate, duration: frames, durationSeconds: frames / sampleRate,
      metadata: {}, byteLength: bytes.length,
      tracks: [{
        id: 1, type: "audio", handlerType: "soun", timescale: sampleRate, duration: frames, language: "und", enabled: true,
        codecDescriptions: [{ formatFourCC: "", codecName: adpcm.codec, sampleRate, channels, bitsPerSample: adpcm.bits }],
        samples,
        ...(options.decodeAudio !== false ? { decodedAudio: { sampleRate, channels: adpcm.codec === "adpcm_g722" ? 1 : channels,
          channelData: [adpcm.codec === "adpcm_g722" ? decodeG722(data, budget) : decodeG726(data, adpcm.bits, budget, true)] } } : {})
      }]
    };
  } else {
    doc = raw.find(plugin => plugin.id === format)!.parse(
      bytes.subarray(offset, size === 0 && options.decodeAudio !== false ? offset : bytes.length),
      { ...options, budget, sampleRate, channels });
    const track = doc.tracks[0]!;
    const frameBytes = channels * track.codecDescriptions[0]!.bitsPerSample! / 8;
    // AU's reference demuxer targets 25 packets/second, capped at 1024 frames.
    const packetFrames = Math.max(1, Math.min(1024, Math.floor(sampleRate / 25)));
    const data = bytes.subarray(offset, size === 0 && options.decodeAudio !== false ? offset : bytes.length);
    budget.checkSamples(Math.ceil(data.length / (packetFrames * frameBytes)));
    const samples: MediaSample[] = [];
    for (let start = 0; start * frameBytes < data.length; start += packetFrames) {
      budget.checkCpu();
      const packet = data.subarray(start * frameBytes, (start + packetFrames) * frameBytes);
      samples.push({ data: packet, size: packet.length, dts: start, pts: start, cts: 0,
        duration: Math.floor(packet.length / frameBytes), isKeyframe: true, sampleDescriptionIndex: 1 });
    }
    doc = { ...doc, tracks: [{ ...track, samples }] };
  }
  doc = { ...doc, tracks: doc.tracks.map(track => ({ ...track,
    samples: track.samples.map(sample => ({ ...sample, offset: sample.data.byteOffset - bytes.byteOffset }))
  })) };
  // Probing reads available packets even when the header declares zero duration.
  // Decoding retains FFmpeg's empty-input behavior for an explicit zero size.
  if (size !== 0xffffffff) {
    const track = doc.tracks[0]!;
    const description = track.codecDescriptions[0]!;
    const duration = Math.floor(size / (description.channels! * description.bitsPerSample! / 8));
    budget.checkDuration(duration / track.timescale);
    doc = { ...doc, duration, durationSeconds: duration / track.timescale, tracks: [{ ...track, duration }] };
  }
  const metadata = { ...doc.metadata };
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let start = 24;
  let key: string | undefined;
  // LF ends a value, but remains part of a pending key until '='.
  for (let i = start; i < offset; i++) {
    if ((i & 4095) === 0) budget.checkCpu();
    const byte = bytes[i]!;
    if (key === undefined && byte === 61) {
      key = decoder.decode(bytes.subarray(start, i)).toLowerCase();
      start = i + 1;
    } else if (key !== undefined && (byte === 0 || byte === 10)) {
      if (key === "title" || key === "artist" || key === "album" || key === "track" || key === "genre") {
        metadata[key === "track" ? "trackNumber" : key] = decoder.decode(bytes.subarray(start, i));
      }
      key = undefined;
      start = i + 1;
    }
    if (byte === 0) break;
  }
  return { ...doc, metadata, containerFormat: "au", byteLength: bytes.length };
}

export function auAst(): MediaAstPlugin {
  return {
    id: "au", formatName: "au", formatLongName: "Sun AU",
    extensions: ["au", "snd"], mimeTypes: ["audio/basic"],
    canDemux: true, canMux: true, supportedVideoCodecs: [],
    supportedAudioCodecs: [...[...encodings.values()].map(format => `pcm_${format}`), "g726le", "g722"],
    detect: bytes => bytes.length >= 4 && new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0) === 0x2e736e64,
    parse: parseAu,
    probe(bytes, options = {}) {
      const doc = parseAu(bytes, { ...options, decodeAudio: false });
      const probe = buildProbeResultFromDoc(doc, bytes.length, options.filename,
        { ...options, formatName: "au", formatLongName: "Sun AU" });
      const { tags, ...format } = probe.format;
      const result = { ...probe, format: tags && Object.keys(tags).length ? probe.format : format,
        packetData: probe.packets && new Map(probe.packets.map((packet, index) =>
        [`${packet.pos}:${packet.size}`, doc.tracks[0]!.samples[index]!.data])) };
      const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const encoding = header.getUint32(12);
      result.streams = result.streams.map(stream => ({ ...stream,
        codec_tag: `0x${encoding.toString(16).padStart(4, "0")}`,
        codec_tag_string: [0, 8, 16, 24].map(shift => {
          const byte = (encoding >>> shift) & 255;
          return byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : `[${byte}]`;
        }).join(""),
        bits_per_sample: stream.codec_name === "adpcm_g726le" ? 0 : stream.bits_per_sample,
        bits_per_raw_sample: encoding === 4 || encoding === 5 ? String(stream.bits_per_sample) : undefined
      }));
      if (options.seekable === false) {
        const unknownLength = header.getUint32(8) === 0xffffffff;
        result.format = { ...result.format, size: undefined,
          bit_rate: unknownLength ? result.streams[0]!.bit_rate : undefined };
        if (unknownLength) {
          result.format = { ...result.format, duration: undefined };
          result.streams = result.streams.map(stream => ({ ...stream, duration_ts: undefined, duration: undefined }));
        }
      }
      // An unknown length needs payload bytes before a sample count can be inferred.
      if (header.getUint32(8) === 0xffffffff && header.getUint32(4) === bytes.length) {
        return { ...result, streams: result.streams.map(stream => ({ ...stream, duration_ts: undefined })) };
      }
      return result;
    },
    serialize(doc, options = {}) {
      const track = doc.tracks.find(track => track.type === "audio");
      if (!track) throw new Error("AU output requires an audio stream");
      const description = track.codecDescriptions[0];
      const codec = options.audioCodec === "copy" ? description?.codecName : options.audioCodec ?? "pcm_s16be";
      const encoding = [...encodings].find(([, format]) => `pcm_${format}` === codec);
      if (!encoding && codec !== "g726le" && codec !== "g722") throw new Error(`Unsupported AU audio codec '${codec}'`);
      const sampleRate = track.decodedAudio?.sampleRate ?? description?.sampleRate;
      const channels = track.decodedAudio?.channels ?? description?.channels;
      if (!sampleRate || !channels) throw new Error("AU output requires sample rate and channels");
      const budget = options.budget ?? new MediaBudgetTracker(options.limits);
      let data: Uint8Array;
      if (codec === "g726le") {
        if (channels !== 1) throw new Error("G.726 requires mono audio");
        if (sampleRate !== 8000) throw new Error("G.726 requires an 8000 Hz sample rate");
        if ((options.audioBitrate ?? 32000) !== 32000) throw new Error("AU G.726 encoding requires a 32000 bit/s bitrate");
        if (!track.decodedAudio) throw new Error("G.726 encoding requires decoded audio");
        data = encodeG726(track.decodedAudio.channelData[0]!, 4, budget, true);
      } else if (codec === "g722") {
        if (channels !== 1) throw new Error("G.722 requires mono audio");
        if (!track.decodedAudio) throw new Error("G.722 encoding requires decoded audio");
        budget.checkDuration(track.decodedAudio.channelData[0]!.length / sampleRate);
        data = encodeG722(track.decodedAudio.channelData[0]!, budget);
      } else {
        data = raw.find(plugin => plugin.id === encoding![1])!.serialize(doc, options);
      }
      const metadata = options.metadata ?? doc.metadata;
      const annotation = new TextEncoder().encode((["title", "artist", "album"] as const)
        .filter(key => metadata[key])
        .map(key => `${key[0]!.toUpperCase()}${key.slice(1)}=${metadata[key]}`)
        .join("\n"));
      const offset = 24 + Math.max(8, Math.ceil((annotation.length + 1) / 8) * 8);
      budget.checkOutputBytes(offset + data.length);
      const bytes = new Uint8Array(offset + data.length);
      const view = new DataView(bytes.buffer);
      [0x2e736e64, offset, options.seekable === false ? 0xffffffff : data.length, encoding?.[0] ?? (codec === "g722" ? 24 : 23), sampleRate, channels].forEach((value, i) => view.setUint32(i * 4, value));
      bytes.set(annotation, 24);
      bytes.set(data, offset);
      return bytes;
    }
  };
}
