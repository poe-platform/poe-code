import { serializeRawVideo } from "./rawvideo.js";
import { encodeFlacChecksumTrack } from "./flac-checksum.js";
import { murmur3 } from "./murmur3.js";
import { createHasher } from "safe-bash-checksum-engine";
import { crc32 } from "safe-bash-checksum-engine/crc32";
import { adler32 } from "safe-bash-checksum-engine/adler32";
import { bytesToHex } from "@noble/hashes/utils.js";
import { encodeWavpackTrack, encodeAlacTrack, demuxVorbisTrack, decodeAacFrames, decodeVorbisFrames, encodeUtf8, type SerializeMediaOptions, type MediaTrack, type MediaDocument, type MediaAstPlugin, type MediaBudgetTracker } from "@poe-code/mp4-ast";

export const hashes = {
  md5: createHasher("md5"), sha160: createHasher("sha1"), sha224: createHasher("sha224"),
  sha256: createHasher("sha256"), sha384: createHasher("sha384"), sha512: createHasher("sha512"),
  ripemd128: createHasher("ripemd128"), ripemd160: createHasher("ripemd160"),
  ripemd256: createHasher("ripemd256"), ripemd320: createHasher("ripemd320"),
  "sha512/224": createHasher("sha512/224"), "sha512/256": createHasher("sha512/256")
};

function videoTimeBase(track: MediaTrack): [number, number] {
  return encoderClock(track.decodedVideoFrames?.[0]?.durationSeconds ||
    (track.samples[0]?.duration ?? 1) / track.timescale);
}

function encoderClock(timeBase: number): [number, number] {
  let value = timeBase;
  let numerator = 1, denominator = 0, previousNumerator = 0, previousDenominator = 1;
  while (Number.isFinite(value)) {
    const whole = Math.floor(value);
    const nextNumerator = whole * numerator + previousNumerator;
    const nextDenominator = whole * denominator + previousDenominator;
    if (nextNumerator > 2147483647 || nextDenominator > 2147483647) break;
    [previousNumerator, numerator] = [numerator, nextNumerator];
    [previousDenominator, denominator] = [denominator, nextDenominator];
    if (Math.abs(numerator / denominator - timeBase) <= timeBase * 1e-12) break;
    value = 1 / (value - whole);
  }
  return [numerator, denominator];
}

export async function serializeFrameChecksum(
  doc: MediaDocument,
  format: string,
  algorithm: string,
  defaultAudioCodec: string | undefined,
  rawAudio: MediaAstPlugin | undefined,
  budget: MediaBudgetTracker,
  formatVersion = 2,
  videoCodec?: string,
  subtitleCodec?: string,
  bitexact = false,
  copyTimestamps = false,
  encoderTimeBases: ReadonlyMap<number, number> = new Map(),
  audioCodecs: ReadonlyMap<number, string> = new Map(),
  encoder?: MediaAstPlugin,
  encoderOptions?: SerializeMediaOptions,
  pixelFormat?: string,
  signal?: AbortSignal,
  outputTimeBases: ReadonlyMap<number, number> = new Map()
): Promise<Uint8Array> {
  const flacStreamInfo = new Map<number, Uint8Array>();
  doc = { ...doc, tracks: doc.tracks.map((track, index) => {
    const audioCodec = audioCodecs.get(index) ?? defaultAudioCodec;
    if (track.type !== "audio") return track;
    if (audioCodec === "wavpack") return encodeWavpackTrack(track, budget);
    if (audioCodec === "alac") return encodeAlacTrack(track, budget);
    if (audioCodec === "flac") {
      if (!encoder?.canMux) throw new Error("FLAC audio AST is not registered");
      const encoded = encodeFlacChecksumTrack(doc, track, encoder, encoderOptions, budget);
      flacStreamInfo.set(index, encoded.streamInfo);
      return encoded.track;
    }
    return audioCodec === "copy" && track.codecDescriptions[0]?.codecName === "vorbis" &&
      !track.codecDescriptions[0].extraData ? demuxVorbisTrack(track) : track;
  }) };
  const name = algorithm.toLowerCase();
  if (format !== "framecrc" && name !== "crc32" && name !== "adler32" && name !== "murmur3" && !Object.hasOwn(hashes, name)) throw new Error(`Unknown hash algorithm '${algorithm}'`);
  function checksum(bytes: Uint8Array): string {
    if (format === "framecrc" || name === "adler32") {
      // framecrc starts Adler-32 at zero; the hash algorithm starts at one.
      let value = format === "framecrc" ? 0 : 1;
      for (let i = 0; i < bytes.length; i += 4096) {
        budget.checkCpu();
        value = adler32(bytes.subarray(i, i + 4096), value);
      }
      return `${format === "framecrc" ? "0x" : ""}${value.toString(16).padStart(8, "0")}`;
    } else if (name === "murmur3") {
      return bytesToHex(murmur3([bytes], budget));
    } else if (name === "crc32") {
      let crc = 0;
      for (let i = 0; i < bytes.length; i += 4096) {
        budget.checkCpu();
        crc = crc32(bytes.subarray(i, i + 4096), crc);
      }
      return crc.toString(16).padStart(8, "0");
    } else {
      const hash = hashes[name as keyof typeof hashes].create();
      try {
        for (let i = 0; i < bytes.length; i += 65536) {
          budget.checkCpu();
          hash.update(bytes.subarray(i, i + 65536));
        }
        return bytesToHex(hash.digest());
      } finally { hash.destroy(); }
    }
  }
  const packetClocks = doc.tracks.map((track, index): [number, number] => {
    const audioCodec = audioCodecs.get(index) ?? defaultAudioCodec;
    const copy = (track.type === "video" ? videoCodec : track.type === "subtitle" ? subtitleCodec : audioCodec) === "copy";
    // Image packets use a synthetic MP4 clock internally; expose the image2 demux clock.
    if (copy) return doc.containerFormat === "image2" && track.type === "video"
      ? videoTimeBase(track) : encoderClock(1 / track.timescale);
    const selected = encoderTimeBases.get(index);
    if (selected !== undefined) return encoderClock(selected);
    return track.type === "video" ? videoTimeBase(track)
      : [1, track.decodedAudio?.sampleRate ?? track.codecDescriptions[0]?.sampleRate ?? track.timescale];
  });
  const clocks = packetClocks.map((clock, index) => {
    const selected = outputTimeBases.get(index);
    return selected === undefined ? clock : encoderClock(selected);
  });
  const lines = format === "framecrc" ? [] : ["#format: frame checksums", `#version: ${formatVersion}`, `#hash: ${name === "adler32" || name === "murmur3" ? name : name.toUpperCase()}`];
  for (const [index, track] of doc.tracks.entries()) {
    const audioCodec = audioCodecs.get(index) ?? defaultAudioCodec;
    if ((track.type === "video" ? videoCodec : track.type === "subtitle" ? subtitleCodec : audioCodec) !== "copy" &&
        !(track.type === "audio" && (audioCodec === "wavpack" || audioCodec === "alac" || audioCodec === "flac"))) continue;
    const codec = track.codecDescriptions[0];
    let extra = codec?.extraData;
    // The FLAC AST retains the file metadata for remuxing; codec extradata is STREAMINFO only.
    if (codec?.codecName === "flac" && extra && extra[0] === 0x66 && extra[1] === 0x4c &&
        extra[2] === 0x61 && extra[3] === 0x43) extra = extra.subarray(8, 42);
    if (extra?.length) lines.push(format === "framecrc"
      ? `#extradata ${index}: ${String(extra.length).padStart(8)}, ${checksum(extra)}`
      : `#extradata ${index}, ${String(extra.length).padStart(31)}, ${checksum(extra)}`);
  }
  if (!bitexact) lines.push("#software: Lavf61.7.100");
  for (const [index, track] of doc.tracks.entries()) {
    const audioCodec = audioCodecs.get(index) ?? defaultAudioCodec;
    if (track.type === "video") {
      if (videoCodec && videoCodec !== "rawvideo" && videoCodec !== "copy") throw new Error(`Unsupported frame checksum video codec '${videoCodec}'`);
      const [num, den] = clocks[index]!;
      const codec = track.codecDescriptions[0];
      lines.push(`#tb ${index}: ${num}/${den}`, `#media_type ${index}: video`,
        `#codec_id ${index}: ${videoCodec === "copy" ? codec?.codecName : "rawvideo"}`,
        `#dimensions ${index}: ${track.width}x${track.height}`,
        `#sar ${index}: ${codec?.sarWidth ?? 1}/${codec?.sarHeight ?? 1}`);
      continue;
    }
    if (track.type === "subtitle" && subtitleCodec === "copy") {
      const [num, den] = clocks[index]!;
      lines.push(`#tb ${index}: ${num}/${den}`, `#media_type ${index}: subtitle`,
        `#codec_id ${index}: ${track.codecDescriptions[0]?.codecName}`);
      continue;
    }
    if (track.type !== "audio") throw new Error("Frame checksum output requires audio, video, or copied subtitle streams");
    const copy = audioCodec === "copy";
    const rate = track.decodedAudio?.sampleRate ?? track.codecDescriptions[0]?.sampleRate ?? track.timescale;
    const channels = track.decodedAudio?.channels ?? track.codecDescriptions[0]?.channels ?? 0;
    const mask = track.decodedAudio?.channelMask;
    const layouts: Record<number, string> = {
      4: "mono", 3: "stereo", 11: "2.1", 7: "3.0", 259: "3.0(back)",
      15: "3.1", 263: "4.0", 51: "quad", 1539: "quad(side)",
      271: "4.1", 55: "5.0", 1543: "5.0(side)", 63: "5.1", 1551: "5.1(side)",
      1799: "6.0", 1807: "6.1", 1591: "7.0", 1599: "7.1", 255: "7.1(wide)"
    };
    const speakers = mask ? ["FL", "FR", "FC", "LFE", "BL", "BR", "FLC", "FRC", "BC", "SL", "SR", "TC", "TFL", "TFC", "TFR", "TBL", "TBC", "TBR"]
      .filter((_, bit) => (mask & (2 ** bit)) !== 0) : [];
    const layout = mask && speakers.length === channels
      ? layouts[mask] ?? `${channels} channels (${speakers.join("+")})`
      : (track.codecDescriptions[0]?.channels === channels ? track.codecDescriptions[0]?.channelLayout : undefined) ??
        ["0 channels", "mono", "stereo", "2.1", "4.0", "5.0", "5.1", "6.1", "7.1"][channels] ?? `${channels} channels`;
    const [num, den] = clocks[index]!;
    lines.push(`#tb ${index}: ${num}/${den}`, `#media_type ${index}: audio`,
      `#codec_id ${index}: ${copy ? track.codecDescriptions[0]?.codecName : audioCodec ?? "pcm_s16le"}`,
      `#sample_rate ${index}: ${track.decodedAudio?.sampleRate ?? track.codecDescriptions[0]?.sampleRate ?? rate}`, `#channel_layout_name ${index}: ${layout}`);
  }
  if (format !== "framecrc") lines.push("#stream#, dts,        pts, duration,     size, hash");
  const rows: { dts: number; rate: number; line: string }[] = [];
  for (const [index, track] of doc.tracks.entries()) {
    const audioCodec = audioCodecs.get(index) ?? defaultAudioCodec;
    const video = track.type === "video";
    const copy = (video ? videoCodec : track.type === "subtitle" ? subtitleCodec : audioCodec) === "copy";
    const copiedAudio = copy && track.type === "audio";
    // Keep MOV's negative-CTTS decode preroll in copied packets, without moving PTS.
    const dtsShift = copy && (doc.containerFormat === "mp4" || doc.containerFormat === "mov")
      ? track.samples.reduce((shift, sample) => Math.max(shift, -sample.cts), 0) : 0;
    const codec = track.codecDescriptions[0];
    let timestampOffset = 0, mediaStart = 0, skipSamples = 0;
    // Copied video seeks retain packet clocks and express their origin as an edit.
    if (copiedAudio || video && copy) {
      for (const edit of track.editList ?? []) {
        if (edit.mediaTime < 0) timestampOffset += edit.segmentDuration * track.timescale / doc.timescale;
        else { mediaStart = edit.mediaTime; timestampOffset -= mediaStart; break; }
      }
      if (codec?.codecName === "mp3") {
        for (const sample of track.samples) {
          budget.checkCpu();
          skipSamples += sample.skipSamples ?? 0;
        }
        if (!track.editList?.length && !copyTimestamps) {
          // FFmpeg rebases the demuxer start time through AV_TIME_BASE (microseconds).
          timestampOffset -= Math.round(Math.round(skipSamples * 1e6 / (codec.sampleRate ?? track.timescale)) * track.timescale / 1e6);
        }
      }
    }
    if (track.type === "audio" && audioCodec !== "wavpack" && audioCodec !== "alac" && audioCodec !== "flac" && !rawAudio?.canMux) throw new Error("Raw audio AST is not registered");
    const decodedAudioPackets: Pick<MediaTrack["samples"][number], "dts" | "pts" | "duration" | "data">[] | undefined =
      track.type === "audio" && !copy && (!track.decodedAudio ||
        codec?.codecName === "aac" && track.samples.some(sample => sample.data.length > 0)) &&
        ["aac", "vorbis"].includes(codec?.codecName ?? "") ? [] : undefined;
    if (decodedAudioPackets && track.codecDescriptions[0]?.codecName === "vorbis") {
      for (const frame of decodeVorbisFrames(track)) {
        budget.checkCpu();
        const duration = frame.channelData[0]!.length / frame.sampleRate * track.timescale;
        const pts = frame.pts / frame.sampleRate * track.timescale;
        const data = rawAudio!.serialize({ ...doc, tracks: [{ ...track,
          decodedAudio: { sampleRate: frame.sampleRate, channels: frame.channelData.length, channelData: frame.channelData }
        }] }, { audioCodec, budget });
        budget.allocateMemory(data.length);
        decodedAudioPackets.push({ dts: pts, pts, duration, data });
      }
    } else if (decodedAudioPackets) {
      const edits = track.editList?.length ? track.editList : [{
        mediaTime: track.samples[0]?.pts ?? 0,
        segmentDuration: track.duration / track.timescale * doc.timescale,
        mediaRateInteger: 1, mediaRateFraction: 0
      }];
      for (const edit of edits) {
        if (edit.mediaRateInteger !== 1 || edit.mediaRateFraction !== 0 || edit.mediaTime < -1) {
          throw new Error("Unsupported AAC edit rate or media time");
        }
      }
      for (const frame of decodeAacFrames(track)) {
        budget.checkCpu();
        let presentation = 0;
        for (const edit of edits) {
          const length = edit.segmentDuration / doc.timescale * track.timescale;
          const skip = Math.max(0, Math.round((edit.mediaTime - frame.pts) / track.timescale * frame.sampleRate));
          // Drop preroll, but retain the final decoder frame beyond the presentation end.
          if (edit.mediaTime !== -1 && frame.pts < edit.mediaTime + length && skip < frame.channelData[0]!.length) {
            const channelData = frame.channelData.map(channel => channel.subarray(skip));
            const duration = channelData[0]!.length / frame.sampleRate * track.timescale;
            const pts = presentation + Math.max(0, frame.pts - edit.mediaTime);
            const data = rawAudio!.serialize({ ...doc, tracks: [{ ...track,
              decodedAudio: { sampleRate: frame.sampleRate, channels: channelData.length, channelData }
            }] }, { audioCodec, budget });
            budget.allocateMemory(data.length);
            decodedAudioPackets.push({ dts: pts, pts, duration, data });
          }
          presentation += length;
        }
      }
    }
    const [num, den] = video && !copy ? videoTimeBase(track) : [1, track.timescale];
    const rate = video ? den / num : copy ? track.timescale : track.decodedAudio?.sampleRate ?? track.codecDescriptions[0]?.sampleRate ?? track.timescale;
    const encodedAudio = track.type === "audio" && (audioCodec === "wavpack" || audioCodec === "alac" || audioCodec === "adpcm_ima_wav" || audioCodec === "flac");
    const payload = track.type !== "audio" || decodedAudioPackets || encodedAudio ? new Uint8Array() : rawAudio!.serialize({ ...doc, tracks: [track] }, { audioCodec, budget });
    let audioPackets = track.samples;
    if (!copy && track.decodedAudio && codec?.codecName.startsWith("pcm_") &&
        track.timescale < rate && audioPackets.every(packet => packet.data.length > 0)) {
      // Recover PCM sizes only for clocks too coarse to represent individual samples.
      // Sample-accurate durations may reflect cuts while packet bytes retain the input.
      const stride = (codec.bitsPerSample ?? 0) / 8 * (codec.channels ?? 0);
      if (stride > 0) {
        let end = Math.round((audioPackets[0]?.pts ?? 0) * rate / track.timescale);
        audioPackets = audioPackets.map(packet => {
          budget.checkCpu();
          const timestamp = Math.round(packet.pts * rate / track.timescale);
          const pts = Math.abs(timestamp - end) <= rate / track.timescale ? end : timestamp;
          const duration = packet.data.length / stride;
          end = pts + duration;
          return { ...packet, dts: pts * track.timescale / rate, pts: pts * track.timescale / rate,
            duration: duration * track.timescale / rate };
        });
      }
    }
    if (track.type === "audio" && !copy && track.codecDescriptions[0]?.codecName === "mp3" && !track.decodedAudio) {
      // The PCM decoder removes encoder delay and padding, including entire packets.
      const ticksPerSample = track.timescale / rate;
      audioPackets = track.samples.map(packet => ({
        ...packet,
        dts: packet.dts + (packet.skipSamples ?? 0) * ticksPerSample,
        pts: packet.pts + (packet.skipSamples ?? 0) * ticksPerSample,
        duration: packet.duration - ((packet.skipSamples ?? 0) + (packet.discardPadding ?? 0)) * ticksPerSample
      })).filter(packet => packet.duration > 0);
      if (!copyTimestamps) {
        const origin = audioPackets[0]?.pts ?? 0;
        audioPackets = audioPackets.map(packet => ({ ...packet, dts: packet.dts - origin, pts: packet.pts - origin }));
      }
    }
    const frames = track.decodedAudio?.channelData[0]?.length ?? Math.round(
      (audioPackets !== track.samples ? audioPackets.reduce((sum, packet) => sum + packet.duration, 0) : track.duration) * rate / track.timescale);
    const bytesPerFrame = frames ? payload.length / frames : 0;
    let offset = 0;
    if (video && !copy && !track.decodedVideoFrames) throw new Error("Frame checksum output requires decoded video frames");
    const packets = video && !copy ? track.decodedVideoFrames!.map(frame => ({
      dts: frame.ptsSeconds * track.timescale, pts: frame.ptsSeconds * track.timescale,
      duration: frame.durationSeconds * track.timescale, frame
    })) : decodedAudioPackets ?? (audioPackets.length ? audioPackets : payload.length ? [{ dts: 0, pts: 0, duration: track.duration, data: payload }] : []);
    const [clockNum, clockDen] = clocks[index]!;
    const clockRate = clockDen / clockNum;
    const [packetNum, packetDen] = packetClocks[index]!;
    const packetRate = packetDen / packetNum;
    let nextAudioPts = 0;
    let previousDts = -Infinity;
    for (const [packetIndex, packet] of packets.entries()) {
      budget.checkCpu();
      // MOV's final empty text sample terminates the track; FFmpeg emits no packet for it.
      if (track.type === "subtitle" && track.codecDescriptions[0]?.codecName === "mov_text" &&
          packet === track.samples.at(-1) && packet.duration === 0 && "data" in packet &&
          (packet.data.length === 0 || packet.data.length === 2 && packet.data[0] === 0 && packet.data[1] === 0)) continue;
      const sampleCount = Math.round(packet.duration * rate / track.timescale);
      const ticks = packet.duration * packetRate / track.timescale;
      // Passthrough video uses llrint for retained positive durations; packet
      // rescaling otherwise retains its nearest-away rounding.
      const durationTicks = "frame" in packet && packet.duration > 0 && ticks % 1 === 0.5
        ? 2 * Math.round(ticks / 2) : Math.round(ticks);
      // Encoded video packets occupy at least one tick, including partial tile sheets.
      const packetDuration = "frame" in packet ? Math.max(1, durationTicks) : durationTicks;
      const duration = Math.round(packetDuration * clockRate / packetRate);
      const memoryBefore = budget.getStats().currentMemoryBytes;
      let size: number, digest: string;
      try {
        let bytes = "frame" in packet ? await serializeRawVideo(
          { ...track, decodedVideoFrames: [packet.frame] }, videoCodec, pixelFormat ?? codec?.pixFmt ?? "rgba", budget, signal, true, false)
          : track.type !== "audio" || decodedAudioPackets || encodedAudio ? packet.data : payload.subarray(offset, offset + (copy ? packet.data.length : Math.min(payload.length - offset, Math.round(sampleCount * bytesPerFrame))));
        const frame = video && copy ? track.decodedVideoFrames?.[packetIndex] : undefined;
        // Y4M samples expose decoded RGBA; stream copy owns the retained packet planes.
        if (frame?.native && bytes === frame.data) bytes = frame.native.pixels;
        size = bytes.length;
        digest = checksum(bytes);
      } finally {
        if ("frame" in packet) budget.releaseMemory(budget.getStats().currentMemoryBytes - memoryBefore);
      }
      offset += size;
      let annotations = "";
      if (copy && "tags" in packet && packet.tags && (format === "framecrc" || formatVersion > 1)) {
        const metadata = encodeUtf8(Object.entries(packet.tags).map(([key, value]) => `${key}\0${value}\0`).join(""));
        budget.allocateMemory(metadata.length);
        if (metadata.length) {
          annotations = `, S=1, ${String(metadata.length).padStart(8)}`;
          if (format !== "framecrc") annotations += `, ${checksum(metadata)}`;
        }
      }
      const streamInfo = flacStreamInfo.get(index);
      if (streamInfo && packet === track.samples.at(-1) && (format === "framecrc" || formatVersion > 1)) {
        annotations = `, S=1, ${String(streamInfo.length).padStart(8)}`;
        if (format !== "framecrc") annotations += `, ${checksum(streamInfo)}`;
      }
      if (format === "framecrc" && copiedAudio && "data" in packet) {
        const discard = codec?.codecName === "aac" && packet.pts + packet.duration <= mediaStart;
        if (discard) annotations += ", F=0x5";
        const skip = codec?.codecName === "mp3"
          ? packet === track.samples[0] && skipSamples > 0
          : ("skipSamples" in packet && packet.skipSamples) ||
            (codec?.codecName === "aac" && packet === track.samples[0] && packet.pts < mediaStart);
        if (skip || ("discardPadding" in packet && packet.discardPadding)) annotations += ", S=1,       10";
      }
      let dts = Math.round((packet.dts + timestampOffset - dtsShift) * packetRate / track.timescale);
      let pts = Math.round((packet.pts + timestampOffset) * packetRate / track.timescale);
      if (track.type === "audio" && !copy) {
        // The audio encoder fills missing timestamps before muxer corrections.
        if (Number.isNaN(pts)) pts = nextAudioPts;
        if (Number.isNaN(dts)) dts = pts;
        nextAudioPts = pts + packetDuration;
      }
      // Muxer clocks rescale encoded packets, independently of encoder timing.
      dts = Math.round(dts * clockRate / packetRate);
      pts = Math.round(pts * clockRate / packetRate);
      // FFmpeg corrects backward audio/video DTS before interleaving; negative starts remain valid.
      if ((track.type === "audio" || video) && dts < previousDts) {
        dts = previousDts;
        pts = Math.max(pts, dts);
      }
      previousDts = dts;
      rows.push({ dts, rate: clockRate,
        line: `${index}, ${String(dts).padStart(10)}, ${String(pts).padStart(10)}, ${String(duration).padStart(8)}, ${String(size).padStart(8)}, ${digest}${annotations}` });
    }
  }
  // Stable sorting preserves output stream order at equal packet timestamps.
  rows.sort((a, b) => {
    budget.checkCpu();
    return a.dts * b.rate - b.dts * a.rate;
  });
  for (const row of rows) lines.push(row.line);
  return encodeUtf8(`${lines.join("\n")}\n`);
}
