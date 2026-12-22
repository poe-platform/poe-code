import {
  MediaBudgetTracker, type MediaDocument, type MediaSample, type ParseMediaOptions
} from "@poe-code/mp4-ast";

export function parseMpegProgramStream(bytes: Uint8Array, options: ParseMediaOptions = {}): MediaDocument {
  const budget = options.budget ?? new MediaBudgetTracker(options.limits);
  budget.checkInputBytes(bytes.length);
  budget.checkStreams(1);
  budget.allocateMemory(bytes.length + 512);
  // PES boundaries can split any picture, including its start code. Assemble
  // one bounded elementary buffer; samples retain views instead of copying it.
  const video = new Uint8Array(bytes.length);
  const timestamps: { offset: number; pts: number; dts: number | undefined }[] = [];
  let length = 0, streamId: number | undefined;
  const timestamp = (offset: number, end: number, prefix: number): number => {
    if (offset + 5 > end || bytes[offset]! >> 4 !== prefix ||
        !(bytes[offset]! & 1) || !(bytes[offset + 2]! & 1) || !(bytes[offset + 4]! & 1)) {
      throw new Error("Invalid MPEG PES timestamp");
    }
    return (bytes[offset]! & 14) * 536870912 + bytes[offset + 1]! * 4194304 +
      (bytes[offset + 2]! & 254) * 16384 + bytes[offset + 3]! * 128 + (bytes[offset + 4]! >> 1);
  };
  for (let offset = 0; offset < bytes.length;) {
    budget.checkCpu();
    if (offset + 4 > bytes.length || bytes[offset] !== 0 || bytes[offset + 1] !== 0 || bytes[offset + 2] !== 1) {
      throw new Error("Invalid MPEG program-stream start code");
    }
    const code = bytes[offset + 3]!;
    if (code === 0xb9) break;
    if (code === 0xba) {
      const mpeg2 = (bytes[offset + 4]! & 0xc0) === 0x40;
      if (!mpeg2 && bytes[offset + 4]! >> 4 !== 2) throw new Error("Invalid MPEG pack header");
      const end = offset + (mpeg2 ? 14 + (bytes[offset + 13]! & 7) : 12);
      if (end > bytes.length) throw new Error("Truncated MPEG pack header");
      offset = end;
      continue;
    }
    if (offset + 6 > bytes.length) throw new Error("Truncated MPEG PES header");
    const end = offset + 6 + bytes[offset + 4]! * 256 + bytes[offset + 5]!;
    if (end > bytes.length) throw new Error("Truncated MPEG PES packet");
    if (code === 0xbb || code === 0xbc || code === 0xbe || code === 0xbf) { offset = end; continue; }
    if (code < 0xe0 || code > 0xef || (streamId !== undefined && streamId !== code)) {
      throw new Error("MPEG program-stream input requires one MPEG video stream");
    }
    streamId = code;
    let payload = offset + 6;
    let pts: number | undefined, dts: number | undefined;
    if ((bytes[payload]! & 0xc0) === 0x80) {
      if (payload + 3 > end) throw new Error("Truncated MPEG-2 PES header");
      const flags = bytes[payload + 1]! >> 6;
      const headerEnd = payload + 3 + bytes[payload + 2]!;
      if (headerEnd > end || flags === 1) throw new Error("Invalid MPEG-2 PES header");
      if (flags >= 2) pts = timestamp(payload + 3, headerEnd, flags);
      if (flags === 3) dts = timestamp(payload + 8, headerEnd, 1);
      payload = headerEnd;
    } else {
      while (payload < end && bytes[payload] === 255) {
        if (payload % 4096 === 0) budget.checkCpu();
        payload++;
      }
      if ((bytes[payload]! & 0xc0) === 0x40) payload += 2;
      const flags = bytes[payload]! >> 4;
      if (flags === 2 || flags === 3) {
        pts = timestamp(payload, end, flags);
        payload += 5;
        if (flags === 3) { dts = timestamp(payload, end, 1); payload += 5; }
      } else if (bytes[payload++] !== 15) throw new Error("Invalid MPEG-1 PES header");
    }
    if (payload >= end) throw new Error("Empty MPEG video PES packet");
    if (pts !== undefined) {
      budget.allocateMemory(32);
      timestamps.push({ offset: length, pts, dts });
    }
    for (let start = payload; start < end; start += 4096) {
      budget.checkCpu();
      const chunk = bytes.subarray(start, Math.min(start + 4096, end));
      video.set(chunk, length);
      length += chunk.length;
    }
    offset = end;
  }
  const samples: MediaSample[] = [];
  const timescale = 90000;
  let width = 0, height = 0, duration = 0, total = 0, mpeg2 = false;
  let sequence = -1, extraData: Uint8Array | undefined;
  let start = 0, picture = false, slice = false, pictureType = 0;
  let pts = 0, dts = 0, nextDts = 0, lastReferencePts: number | undefined;
  let timestampIndex = 0;
  const finish = (end: number) => {
    if (!picture) return;
    if (!slice) throw new Error("Truncated MPEG video picture");
    budget.checkSamples(samples.length + 1);
    total = Math.max(total, pts + duration - (samples[0]?.pts ?? pts));
    budget.checkDuration(total / timescale);
    budget.allocateMemory(128);
    samples.push({ data: video.subarray(start, end), offset: start, size: end - start,
      pts, dts, cts: pts - dts, duration, isKeyframe: pictureType === 1, sampleDescriptionIndex: 1 });
    nextDts = dts + duration;
    if (pictureType !== 3) lastReferencePts = pts;
    start = end;
    picture = false;
    slice = false;
  };
  for (let offset = 0; offset + 3 < length; offset++) {
    if (offset % 4096 === 0) budget.checkCpu();
    if (video[offset] !== 0 || video[offset + 1] !== 0 || video[offset + 2] !== 1) continue;
    const code = video[offset + 3]!;
    if (code === 0xb3 || code === 0xb8 || code === 0) finish(offset);
    if (sequence >= 0 && !extraData && code !== 0xb3 && code !== 0xb5) {
      extraData = video.subarray(sequence, offset);
    }
    if (code === 0xb3) {
      if (offset + 12 > length) throw new Error("Truncated MPEG sequence header");
      width = video[offset + 4]! * 16 + (video[offset + 5]! >> 4);
      height = (video[offset + 5]! & 15) * 256 + video[offset + 6]!;
      duration = [0, 3753.75, 3750, 3600, 3003, 3000, 1800, 1501.5, 1500][video[offset + 7]! & 15] ?? 0;
      if (!width || !height || !duration || !(video[offset + 10]! & 32)) throw new Error("Invalid MPEG sequence header");
      sequence = offset;
    } else if (code === 0xb5 && video[offset + 4]! >> 4 === 1) {
      if (sequence < 0 || offset + 10 > length) throw new Error("Invalid MPEG-2 sequence extension");
      mpeg2 = true;
      width |= ((video[offset + 5]! & 1) * 2 + (video[offset + 6]! >> 7)) * 4096;
      height |= ((video[offset + 6]! >> 5) & 3) * 4096;
      duration *= ((video[offset + 9]! & 31) + 1) / (((video[offset + 9]! >> 5) & 3) + 1);
    } else if (code === 0) {
      if (!width || offset + 8 > length) throw new Error("Invalid MPEG picture header");
      pictureType = (video[offset + 5]! >> 3) & 7;
      if (pictureType < 1 || pictureType > 3) throw new Error("Invalid MPEG picture coding type");
      // A PES timestamp belongs to the first picture beginning in its payload,
      // even when the payload starts with the tail of the preceding picture.
      let time: typeof timestamps[number] | undefined;
      while (timestampIndex < timestamps.length && timestamps[timestampIndex]!.offset <= start) {
        budget.checkCpu();
        time = timestamps[timestampIndex++];
      }
      pts = time?.pts ?? (pictureType === 3 ? nextDts : nextDts + duration);
      dts = time?.dts ?? (pictureType === 3 ? pts : lastReferencePts ?? pts - duration);
      picture = true;
    } else if (code >= 1 && code <= 0xaf) {
      if (!picture || offset + 4 === length) throw new Error("Invalid MPEG video slice");
      slice = true;
    }
  }
  finish(length);
  if (!samples.length) throw new Error("No MPEG video pictures found");
  return {
    containerFormat: "mpeg", timescale, duration: total, durationSeconds: total / timescale,
    byteLength: bytes.length, metadata: {},
    tracks: [{ id: 1, type: "video", handlerType: "vide", timescale, duration: total,
      width, height, language: "und", enabled: true,
      codecDescriptions: [{ codecName: mpeg2 ? "mpeg2video" : "mpeg1video", formatFourCC: mpeg2 ? "MPG2" : "MPG1",
        width, height, extraData }], samples }]
  };
}
