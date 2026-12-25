import { buildProbeResultFromDoc } from "../mp4.js";
import { MediaBudgetTracker, type MediaAstPlugin, type MediaCodecDescription, type MediaDocument, type MediaSample, type MediaTrack, type ParseMediaOptions } from "../types.js";
import { audioCodecTags, videoCodecTags } from "./riff-codecs.js";

const headerGuid = "3026b2758e66cf11a6d900aa0062ce6c";
const dataGuid = "3626b2758e66cf11a6d900aa0062ce6c";
const fileGuid = "a1dcab8c47a9cf118ee400c00c205365";
const streamGuid = "9107dcb7b7a9cf118ee600c00c205365";
const audioGuid = "409e69f84d5bcf11a8fd00805f5c442b";
const videoGuid = "c0ef19bc4d5bcf11a8fd00805f5c442b";
const guid = (bytes: Uint8Array, offset: number): string => Array.from(bytes.subarray(offset, offset + 16), byte => byte.toString(16).padStart(2, "0")).join("");

function parseAsf(bytes: Uint8Array, options: ParseMediaOptions = {}): MediaDocument {
  const budget = options.budget ?? new MediaBudgetTracker(options.limits);
  budget.checkInputBytes(bytes.length);
  if (guid(bytes, 0) !== headerGuid) throw new Error("Invalid ASF signature");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bounds = (offset: number, size: number, end = bytes.length): void => {
    if (!Number.isSafeInteger(size) || size < 0 || offset < 0 || size > end - offset) throw new Error("Invalid ASF data bounds");
  };
  const u64 = (offset: number): number => {
    bounds(offset, 8);
    const value = Number(view.getBigUint64(offset, true));
    if (!Number.isSafeInteger(value)) throw new Error("Invalid ASF integer");
    return value;
  };
  bounds(0, 30);
  const headerEnd = u64(16);
  bounds(30, headerEnd - 30);
  let packetSize = 0, preroll = 0, duration = 0;
  const tracks: MediaTrack[] = [];
  const byId = new Map<number, { track: MediaTrack; samples: MediaSample[]; partial?: { data: Uint8Array; written: number; pts: number; key: boolean; offset: number; packetOffset: number; number: number } }>();
  const count = view.getUint32(24, true);
  let offset = 30;
  for (let object = 0; object < count; object++) {
    budget.checkCpu();
    bounds(offset, 24, headerEnd);
    const id = guid(bytes, offset), size = u64(offset + 16), start = offset + 24, end = offset + size;
    bounds(start, size - 24, headerEnd);
    if (id === fileGuid) {
      bounds(start, 80, end);
      preroll = u64(start + 56);
      duration = Math.max(0, u64(start + 40) / 10000 - preroll);
      packetSize = view.getUint32(start + 72, true);
      budget.checkDuration(duration / 1000);
    } else if (id === streamGuid) {
      bounds(start, 54, end);
      const type = guid(bytes, start);
      const streamId = view.getUint16(start + 48, true) & 127;
      const data = start + 54, length = view.getUint32(start + 40, true);
      bounds(data, length, end);
      let description: MediaCodecDescription;
      if (type === audioGuid) {
        bounds(data, 16, data + length);
        const tag = view.getUint16(data, true), bits = view.getUint16(data + 14, true);
        const channels = view.getUint16(data + 2, true), sampleRate = view.getUint32(data + 4, true);
        if (!channels || !sampleRate) throw new Error("Invalid ASF audio parameters");
        const extraLength = length >= 18 ? view.getUint16(data + 16, true) : 0;
        bounds(data + Math.min(18, length), extraLength, data + length);
        description = { formatFourCC: String.fromCharCode(tag & 255, tag >> 8, 0, 0),
          codecName: tag === 1 || tag === 3 ? `pcm_${tag === 3 ? "f" : bits === 8 ? "u" : "s"}${bits}${bits === 8 ? "" : "le"}` : audioCodecTags[tag] ?? "",
          channels, sampleRate, bitsPerSample: bits, extraData: bytes.subarray(data + 18, data + 18 + extraLength) };
      } else if (type === videoGuid) {
        bounds(data, 51, data + length);
        const bitmap = data + 11, bitmapSize = view.getUint32(bitmap, true);
        if (bitmapSize < 40) throw new Error("Invalid ASF bitmap header");
        bounds(bitmap, bitmapSize, data + length);
        const width = view.getInt32(bitmap + 4, true), height = Math.abs(view.getInt32(bitmap + 8, true));
        if (width <= 0 || !height) throw new Error("Invalid ASF video dimensions");
        const fourcc = String.fromCharCode(...bytes.subarray(bitmap + 16, bitmap + 20));
        description = { formatFourCC: fourcc, codecName: videoCodecTags[fourcc] ?? "", width, height,
          extraData: bytes.subarray(bitmap + 40, data + length) };
      } else { offset = end; continue; }
      if (!streamId || byId.has(streamId)) throw new Error("Invalid ASF stream id");
      budget.checkStreams(tracks.length + 1);
      const samples: MediaSample[] = [];
      const track: MediaTrack = { id: streamId, type: type === audioGuid ? "audio" : "video", handlerType: type === audioGuid ? "soun" : "vide",
        timescale: 1000, duration, language: "und", enabled: true, width: description.width, height: description.height,
        codecDescriptions: [description], samples };
      tracks.push(track);
      byId.set(streamId, { track, samples });
    }
    offset = end;
  }
  if (!tracks.length || !packetSize) throw new Error("Missing ASF stream or file properties");
  let foundData = false;
  for (offset = headerEnd; offset < bytes.length;) {
    budget.checkCpu();
    bounds(offset, 24);
    const size = u64(offset + 16), start = offset + 24, end = offset + size;
    bounds(start, size - 24);
    if (guid(bytes, offset) !== dataGuid) { offset = end; continue; }
    foundData = true;
    bounds(start, 26, end);
    let pos = start + 26;
    while (pos < end) {
      budget.checkCpu();
      const packetStart = pos;
      let packetEnd = Math.min(end, pos + packetSize);
      const read = (size: number): number => {
        bounds(pos, size, packetEnd);
        const result = size === 1 ? bytes[pos]! : size === 2 ? view.getUint16(pos, true) : view.getUint32(pos, true);
        pos += size;
        return result;
      };
      const field = (type: number, fallback = 0): number => (type & 3) === 0 ? fallback : read([0, 1, 2, 4][type & 3]!);
      let flags = read(1);
      if (flags & 128) {
        bounds(pos, flags & 15, packetEnd);
        pos += flags & 15;
        flags = read(1);
      }
      const properties = read(1);
      const length = field(flags >> 5, packetSize);
      field(flags >> 1); // Sequence number.
      const padding = field(flags >> 3);
      bounds(packetStart, length, end);
      packetEnd = packetStart + length;
      const sendTime = read(4);
      read(2); // Packet duration.
      const segments = flags & 1 ? read(1) : 1;
      const payloadEnd = packetEnd - padding;
      if (payloadEnd < pos) throw new Error("Invalid ASF packet padding");
      const nextPacket = packetEnd;
      packetEnd = payloadEnd;
      for (let payload = 0; payload < (segments & 63); payload++) {
        budget.checkCpu();
        const stream = read(1), state = byId.get(stream & 127);
        const number = field(properties >> 4), fragmentOffset = field(properties >> 2), replicated = field(properties);
        bounds(pos, replicated, payloadEnd);
        let objectSize = 0, pts = sendTime - preroll, delta = 0;
        if (replicated >= 8) {
          objectSize = view.getUint32(pos, true);
          pts = view.getUint32(pos + 4, true) - preroll;
        } else if (replicated === 1) {
          pts = fragmentOffset - preroll;
          delta = bytes[pos]!;
        } else if (replicated !== 0) throw new Error("Invalid ASF replicated data");
        pos += replicated;
        const length = flags & 1 ? field(segments >> 6) : payloadEnd - pos;
        bounds(pos, length, payloadEnd);
        const fragment = bytes.subarray(pos, pos + length), fragmentStart = pos;
        pos += length;
        if (!state) continue;
        const append = (data: Uint8Array, pts: number, offset: number, key: boolean, packetOffset = packetStart): void => {
          budget.checkSamples(state.samples.length + 1);
          budget.checkDuration(Math.max(0, pts / 1000));
          state.samples.push({ data, size: data.length, offset, packetOffset, pts, dts: pts, cts: 0, duration: 0,
            isKeyframe: key, sampleDescriptionIndex: 1 });
        };
        if (replicated === 1) {
          for (let at = 0; at < fragment.length;) {
            const length = fragment[at++]!;
            bounds(at, length, fragment.length);
            append(fragment.subarray(at, at + length), pts, fragmentStart + at, Boolean(stream & 128));
            at += length;
            pts += delta;
          }
        } else if (fragmentOffset === 0 && (!objectSize || objectSize === length)) {
          append(fragment, pts, fragmentStart, Boolean(stream & 128));
        } else {
          if (fragmentOffset === 0) {
            bounds(0, objectSize);
            budget.allocateMemory(objectSize);
            state.partial = { data: new Uint8Array(objectSize), written: 0, pts, offset: fragmentStart, packetOffset: packetStart, key: Boolean(stream & 128), number };
          }
          const partial = state.partial;
          if (!partial || partial.number !== number || partial.written !== fragmentOffset) throw new Error("Invalid ASF fragment sequence");
          bounds(fragmentOffset, length, partial.data.length);
          partial.data.set(fragment, fragmentOffset);
          partial.written += length;
          if (partial.written === partial.data.length) {
            append(partial.data, partial.pts, partial.offset, partial.key, partial.packetOffset);
            delete state.partial;
          }
        }
      }
      pos = nextPacket;
    }
    offset = end;
  }
  if (!foundData || [...byId.values()].some(state => state.partial)) throw new Error("Truncated ASF data");
  return { containerFormat: "asf", timescale: 1000, duration, durationSeconds: duration / 1000, byteLength: bytes.length, metadata: {},
    tracks: tracks.map(track => ({ ...track, samples: track.samples.map((sample, i, samples) => ({ ...sample,
      duration: Math.max(0, (samples[i + 1]?.pts ?? sample.pts + (i ? sample.pts - samples[i - 1]!.pts : duration - sample.pts)) - sample.pts) })) })) };
}

export function asfAst(): MediaAstPlugin {
  return {
    id: "asf", formatName: "asf", formatLongName: "ASF (Advanced / Active Streaming Format)", extensions: ["asf", "wmv", "wma"], mimeTypes: ["video/x-ms-asf"],
    canDemux: true, canMux: false, supportedVideoCodecs: Object.values(videoCodecTags), supportedAudioCodecs: Object.values(audioCodecTags),
    detect: bytes => guid(bytes, 0) === headerGuid,
    parse: parseAsf,
    probe(bytes, options = {}) {
      const doc = parseAsf(bytes, options);
      const result = buildProbeResultFromDoc(doc, bytes.length, options.filename,
        { ...options, formatName: "asf", formatLongName: "ASF (Advanced / Active Streaming Format)" });
      // Several payloads can share both a transport packet position and size.
      const packetData = new Map<string, Uint8Array>();
      if (options.showPackets) for (const [index, track] of doc.tracks.entries()) {
        for (const sample of track.samples) {
          packetData.set(`${index}:${sample.offset}:${sample.size}`, sample.data);
        }
      }
      return { ...result, packetData };
    },
    serialize() { throw new Error("ASF serialization is not supported"); }
  };
}
