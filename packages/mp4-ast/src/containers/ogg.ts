import { readOgg, oggCrc, normalizeVorbisCommentKey, writeAudioMetadata } from "@poe-code/audio-ast";
import { encodeOggAudio } from "@poe-code/media-codecs";
import { decodeOpusPackets, opusPacketDuration } from "../opus.js";
import { concatBytes } from "../binary.js";
import { MediaBudgetTracker, type MediaDocument, type MediaProbeSource, type MediaSample, type MediaTrack, type SerializeMediaOptions } from "../types.js";
import { encodeFlacPackets } from "./flac.js";

function page(packets: readonly Uint8Array[], sequence: number, flags: number, granule: number, serial = 1): Uint8Array {
  const segments = packets.reduce((sum, packet) => sum + Math.floor(packet.length / 255) + 1, 0);
  if (segments > 255) throw new Error("Ogg packet exceeds one-page encoder limit");
  const bytes = new Uint8Array(27 + segments + packets.reduce((sum, packet) => sum + packet.length, 0));
  bytes.set([79, 103, 103, 83, 0, flags]);
  const view = new DataView(bytes.buffer);
  view.setBigUint64(6, BigInt(granule), true);
  view.setUint32(14, serial, true);
  view.setUint32(18, sequence, true);
  bytes[26] = segments;
  let lace = 27, offset = 27 + segments;
  for (const packet of packets) {
    for (let i = 0; i < Math.floor(packet.length / 255); i++) bytes[lace++] = 255;
    bytes[lace++] = packet.length % 255;
    bytes.set(packet, offset);
    offset += packet.length;
  }
  view.setUint32(22, oggCrc(bytes), true);
  return bytes;
}

/** Flush whole packets at the duration target or the Ogg lacing limit. */
function audioPages(packets: readonly { data: Uint8Array; granule: number }[], sequence: number,
  sampleRate: number, pageDuration = 1_000_000, serial = 1): Uint8Array[] {
  const pages: Uint8Array[] = [];
  let group: Uint8Array[] = [], segments = 0, start = 0, granule = 0;
  for (const [index, packet] of packets.entries()) {
    const count = Math.floor(packet.data.length / 255) + 1;
    if (segments + count > 255 && group.length) {
      pages.push(page(group, sequence++, 0, granule, serial));
      group = []; segments = 0; start = granule;
    }
    group.push(packet.data); segments += count; granule = packet.granule;
    const last = index === packets.length - 1;
    if (last || (pageDuration > 0 && (granule - start) * 1_000_000 >= pageDuration * sampleRate)) {
      pages.push(page(group, sequence++, last ? 4 : 0, granule, serial));
      group = []; segments = 0; start = granule;
    }
  }
  return pages;
}

/** Ogg FLAC mapping version 1.0: preserve PCM without introducing a lossy codec. */
export function serializeOggFlac(doc: MediaDocument, compressionLevel?: number, sampleFormat?: string, serial = 1, frameSize?: number, lpcType?: string, channelMode?: string, lpcPasses?: number, budget?: MediaBudgetTracker, lpcCoeffPrecision?: number, multiDimQuant?: number, minPredictionOrder?: number, maxPredictionOrder?: number, predictionOrderMethod?: string, minPartitionOrder?: number, maxPartitionOrder?: number, exactRiceParameters?: number): Uint8Array {
  const [header, ...frames] = encodeFlacPackets(doc, false, compressionLevel, sampleFormat, frameSize, lpcType, channelMode, lpcPasses, budget, lpcCoeffPrecision, multiDimQuant, minPredictionOrder, maxPredictionOrder, predictionOrderMethod, minPartitionOrder, maxPartitionOrder, exactRiceParameters);
  if (!header || header.length !== 42 || frames.length === 0) throw new Error("Ogg FLAC encoding requires decoded PCM audio");
  const identification = new Uint8Array(51);
  identification.set([0x7f, 70, 76, 65, 67, 1, 0, 0, 1]);
  identification.set(header, 9);
  identification[13] = 0; // STREAMINFO is followed by VORBIS_COMMENT
  const comments = new Uint8Array([0x84, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0]);
  const pages = [page([identification], 0, 2, 0, serial), page([comments], 1, 0, 0, serial)];
  const total = Number(new DataView(header.buffer, header.byteOffset + 18, 8).getBigUint64(0) & 0xfffffffffn);
  for (let i = 0; i < frames.length; i++) {
    pages.push(page([frames[i]!], i + 2, i === frames.length - 1 ? 4 : 0, Math.min(total, (i + 1) * 2048), serial));
  }
  return concatBytes(pages);
}

export function extractOggFlac(bytes: Uint8Array): Uint8Array | undefined {
  const packets: Uint8Array[] = [];
  let pending: Uint8Array[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 27 > bytes.length) throw new Error("Truncated Ogg page");
    if (bytes[offset] !== 79 || bytes[offset + 1] !== 103 || bytes[offset + 2] !== 103 || bytes[offset + 3] !== 83) throw new Error("Invalid Ogg page");
    const segments = bytes[offset + 26]!;
    const start = offset + 27 + segments;
    if (start > bytes.length) throw new Error("Truncated Ogg lacing table");
    let length = 0;
    for (let i = 0; i < segments; i++) length += bytes[offset + 27 + i]!;
    if (start + length > bytes.length) throw new Error("Truncated Ogg packet");
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, start + length - offset);
    if (view.getUint32(22, true) !== oggCrc(bytes.subarray(offset, start + length))) throw new Error("Ogg CRC mismatch");
    if (Boolean(bytes[offset + 5]! & 1) !== (pending.length > 0)) throw new Error("Invalid Ogg packet continuation");
    let cursor = start;
    for (let i = 0; i < segments; i++) {
      const size = bytes[offset + 27 + i]!;
      pending.push(bytes.subarray(cursor, cursor + size));
      cursor += size;
      if (size < 255) {
        packets.push(concatBytes(pending));
        pending = [];
        if (packets.length === 1) {
          const first = packets[0]!;
          if (first[0] !== 0x7f || first[1] !== 70 || first[2] !== 76 || first[3] !== 65 || first[4] !== 67) return undefined;
        }
      }
    }
    offset = start + length;
  }
  if (pending.length) throw new Error("Truncated Ogg packet");
  const first = packets[0];
  if (!first) return undefined;
  if (first.length !== 51 || first[5] !== 1) throw new Error("Unsupported Ogg FLAC mapping");
  return concatBytes([first.subarray(9), ...packets.slice(1)]);
}


export function serializeOgg(doc: MediaDocument, options: SerializeMediaOptions = {}): Uint8Array {
  const serialOffset = options.serialOffset ?? 1;
  if (!Number.isInteger(serialOffset) || serialOffset < 0 || serialOffset > 2147483647) throw new Error("Invalid serial_offset: expected an integer from 0 to 2147483647");
  const codec = options.audioCodec ?? (options.format === "opus" ? "opus" : "vorbis");
  if (codec === "flac") return serializeOggFlac(doc, options.compressionLevel, options.sampleFormat, serialOffset, options.frameSize, options.lpcType, options.channelMode, options.lpcPasses, options.budget ?? new MediaBudgetTracker(options.limits), options.lpcCoeffPrecision, options.multiDimQuant, options.minPredictionOrder, options.maxPredictionOrder, options.predictionOrderMethod, options.minPartitionOrder, options.maxPartitionOrder, options.exactRiceParameters);
  if (codec === "copy") {
    const track = doc.tracks[0];
    if (doc.tracks.length === 1 && track?.codecDescriptions[0]?.codecName === "vorbis" && !track.codecDescriptions[0].extraData) {
      const tags = Object.fromEntries(Object.entries(track.metadata ?? doc.metadata).filter(([, value]) => typeof value === "string"));
      const bytes = writeAudioMetadata(concatBytes(track.samples.map(sample => sample.data)), tags);
      if (options.serialOffset !== undefined) {
        let offset = 0;
        while (offset < bytes.length) {
          const segments = bytes[offset + 26]!;
          let length = 27 + segments;
          for (let i = 0; i < segments; i++) length += bytes[offset + 27 + i]!;
          const view = new DataView(bytes.buffer, bytes.byteOffset + offset, length);
          view.setUint32(14, serialOffset, true);
          view.setUint32(22, oggCrc(bytes.subarray(offset, offset + length)), true);
          offset += length;
        }
      }
      return bytes;
    }
    const headers: Uint8Array[] = [], bodies: Uint8Array[] = [];
    for (const [index, track] of doc.tracks.entries()) {
      const description = track.codecDescriptions[0];
      const vorbis = description?.codecName === "vorbis";
      if ((!vorbis && description?.codecName !== "opus") || !description?.extraData) throw new Error("Ogg stream copy requires Opus or Vorbis packets");
      let head = description.extraData, setup: Uint8Array | undefined;
      if (vorbis) {
        if (head[0] !== 2) throw new Error("Invalid Vorbis header lacing");
        let offset = 1;
        const lengths: number[] = [];
        for (let index = 0; index < 2; index++) {
          let length = 0, lace: number;
          do {
            if (offset >= head.length) throw new Error("Truncated Vorbis header lacing");
            lace = head[offset++]!; length += lace;
          } while (lace === 255);
          lengths.push(length);
        }
        const setupOffset = offset + lengths[0]! + lengths[1]!;
        if (setupOffset >= head.length) throw new Error("Truncated Vorbis headers");
        setup = head.subarray(setupOffset);
        head = head.subarray(offset, offset + lengths[0]!);
      }
      const serial = index + serialOffset;
      headers.push(page([head], 0, 2, 0, serial));
      const comments = Object.entries(track.metadata ?? doc.metadata).map(([key, value]) => new TextEncoder().encode(`${key}=${value}`));
      const prefix = vorbis ? new Uint8Array([3, 118, 111, 114, 98, 105, 115]) : new TextEncoder().encode("OpusTags");
      const tags = new Uint8Array(prefix.length + 8 + Number(vorbis) + comments.reduce((size, comment) => size + 4 + comment.length, 0));
      tags.set(prefix);
      const view = new DataView(tags.buffer);
      view.setUint32(prefix.length + 4, comments.length, true);
      let offset = prefix.length + 8;
      for (const comment of comments) {
        view.setUint32(offset, comment.length, true); tags.set(comment, offset + 4); offset += 4 + comment.length;
      }
      if (vorbis) tags[offset] = 1;
      headers.push(page(setup ? [tags, setup] : [tags], 1, 0, 0, serial));
      let granule = 0;
      bodies.push(...audioPages(track.samples.map(sample => {
        granule = vorbis ? sample.pts + sample.duration
          : granule + opusPacketDuration(sample.data) - Math.round((sample.discardPaddingNs ?? 0) * 48000 / 1e9);
        return { data: sample.data, granule };
      }), 2, track.timescale, options.pageDuration, serial));
    }
    // All identification pages must precede the remaining headers and audio.
    return concatBytes([...headers.filter((_, index) => index % 2 === 0), ...headers.filter((_, index) => index % 2 === 1), ...bodies]);
  }
  const audio = doc.tracks.find(track => track.type === "audio")?.decodedAudio;
  if (!audio) throw new Error("Ogg encoding requires decoded PCM audio");
  if (codec !== "vorbis" && codec !== "libvorbis" && codec !== "opus" && codec !== "libopus") {
    throw new Error(`Unsupported Ogg audio codec: ${codec}`);
  }
  const encoded = encodeOggAudio(codec === "opus" || codec === "libopus" ? "opus" : "vorbis", audio.sampleRate,
    audio.channelData.map(channel => channel instanceof Float32Array ? channel : Float32Array.from(channel)), options.audioBitrate);
  const pages = encoded.headers.map((header, index) => page([header], index, index === 0 ? 2 : 0, 0, serialOffset));
  pages.push(...audioPages(encoded.packets, encoded.headers.length,
    codec === "opus" || codec === "libopus" ? 48000 : audio.sampleRate, options.pageDuration, serialOffset));
  const tags = Object.fromEntries(Object.entries(options.metadata ?? doc.metadata).filter(([, value]) => typeof value === "string"));
  const bytes = concatBytes(pages);
  return Object.keys(tags).length ? writeAudioMetadata(bytes, tags) : bytes;
}

/** Read the existing FLAC mapping without retaining packets or encoded audio. */
export async function readOggFlacHeader(source: MediaProbeSource, options: { signal?: AbortSignal; checkpoint?: () => void | Promise<void> } = {}): Promise<{ header: Uint8Array; size: number } | undefined> {
  options.signal?.throwIfAborted();
  if (!Number.isSafeInteger(source.size) || source.size < 0) throw new RangeError("Invalid Ogg source size");
  const identification = new Uint8Array(51);
  let offset = 0, packetSize = 0, firstSize = -1, payloadSize = 0, mapped = false;
  const read = async (length: number) => {
    if (length > source.size - offset) throw new Error("Truncated Ogg page");
    const bytes = new Uint8Array(length);
    for (let used = 0; used < length;) {
      options.signal?.throwIfAborted();
      const chunk = await source.read(offset, length - used);
      options.signal?.throwIfAborted();
      if (!chunk.length) throw new Error("Truncated Ogg page");
      if (chunk.length > length - used) throw new Error("Ogg source returned more bytes than requested");
      bytes.set(chunk, used); used += chunk.length; offset += chunk.length;
    }
    await options.checkpoint?.(); options.signal?.throwIfAborted();
    return bytes;
  };
  while (offset < source.size) {
    const start = offset, header = await read(27);
    if (header[0] !== 79 || header[1] !== 103 || header[2] !== 103 || header[3] !== 83) throw new Error("Invalid Ogg page");
    const lacing = await read(header[26]!);
    let checksum = oggCrc(lacing, oggCrc(header), 27);
    const continuation = Boolean(header[5]! & 1) !== (packetSize > 0);
    let remaining = 0, chunk: Uint8Array = new Uint8Array(), used = 0;
    for (const length of lacing) remaining += length;
    for (const length of lacing) {
      for (let pending = length; pending;) {
        if (used === chunk.length) {
          chunk = await read(Math.min(16384, remaining)); used = 0;
          checksum = oggCrc(chunk, checksum, offset - start - chunk.length);
          remaining -= chunk.length;
        }
        const take = Math.min(pending, chunk.length - used);
        if (firstSize < 0 && packetSize < identification.length) identification.set(chunk.subarray(used, used + Math.min(take, identification.length - packetSize)), packetSize);
        packetSize += take; payloadSize += take; used += take; pending -= take;
      }
      if (length < 255) {
        if (firstSize < 0) {
          firstSize = packetSize;
          mapped = firstSize >= 5 && identification[0] === 127 && identification[1] === 70 && identification[2] === 76 && identification[3] === 65 && identification[4] === 67;
        }
        packetSize = 0;
      }
    }
    if (checksum !== new DataView(header.buffer).getUint32(22, true)) throw new Error("Ogg CRC mismatch");
    if (continuation) throw new Error("Invalid Ogg packet continuation");
    if (firstSize >= 0 && !mapped) return undefined;
  }
  if (packetSize) throw new Error("Truncated Ogg packet");
  if (firstSize < 0) return undefined;
  if (firstSize !== 51 || identification[5] !== 1) throw new Error("Unsupported Ogg FLAC mapping");
  return { header: identification.subarray(9), size: payloadSize - 9 };
}

/** Keep simultaneous logical streams separate and join compatible sequential links. */
export function demuxOggOpus(bytes: Uint8Array, doc: MediaDocument, decodeAudio = false): MediaDocument {
  const { packets } = readOgg(bytes);
  const lanes: typeof packets[] = [];
  const serialLanes = new Map<number, number>();
  const active = new Set<number>();
  const tracks: MediaTrack[] = [];
  let ordinal = 0, streamIndex = 0;
  for (const packet of packets) {
    if (packet.bos) {
      if (!active.size) ordinal = 0;
      const lane = ordinal++;
      serialLanes.set(packet.serial, lane);
      active.add(packet.serial);
      if (!lanes[lane]) {
        lanes[lane] = [];
        tracks[lane] = doc.tracks[streamIndex]!;
      } else {
        tracks[lane] = { ...tracks[lane]!, duration: tracks[lane]!.duration + doc.tracks[streamIndex]!.duration };
      }
      streamIndex++;
    }
    lanes[serialLanes.get(packet.serial)!]!.push(packet);
    if (packet.eos) active.delete(packet.serial);
  }
  // Opus comments belong to each logical stream, not to the Ogg container.
  return { ...doc, metadata: {}, tracks: lanes.map((packets, index) => {
    const head = packets[0]!.data;
    const preSkip = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint16(10, true);
    const samples: MediaSample[] = [];
    let serial: number | undefined, ended = true, headerIndex = 0, position = 0, pts = -preSkip;
    for (const packet of packets) {
      if (packet.bos) {
        if (!ended || packet.data.length !== head.length || packet.data.some((byte, index) => byte !== head[index])) {
          throw new Error("Unsupported multiplexed or incompatible chained Ogg Opus streams");
        }
        serial = packet.serial;
        ended = false;
        headerIndex = 0;
        position = 0;
      }
      if (packet.serial !== serial) throw new Error("Unsupported multiplexed Ogg Opus streams");
      if (headerIndex++ < 2) continue;
      const data = packet.data, duration = opusPacketDuration(data);
      position += duration;
      const padding = packet.eos ? position - Number(packet.granule) : 0;
      if (padding < 0 || padding > duration) throw new Error("Invalid Opus final granule");
      samples.push({ ...(packet.offset === undefined ? {} : { offset: packet.offset }), data, pts, dts: pts, cts: 0, duration: duration - padding,
        size: data.length, isKeyframe: true, sampleDescriptionIndex: 1,
        ...(headerIndex === 3 && preSkip ? { skipSamples: preSkip } : {}),
        ...(padding ? { discardPaddingNs: Math.round(padding * 1e9 / 48000) } : {}) });
      pts += duration - padding;
      ended = packet.eos;
    }
    const track = tracks[index]!;
    const metadata = Object.fromEntries(Object.entries(track.metadata ?? {}).map(([key, value]) => [normalizeVorbisCommentKey(key), value]));
    return { ...track, id: index + 1, samples,
      language: metadata.LANGUAGE ?? track.language,
      ...(decodeAudio ? { decodedAudio: decodeOpusPackets(packets) } : {}),
      metadata,
      codecDelayNs: preSkip * 1e9 / 48000, seekPreRollNs: 80_000_000,
      codecDescriptions: [{ ...track.codecDescriptions[0]!, extraData: head }]
    };
  }) };
}
