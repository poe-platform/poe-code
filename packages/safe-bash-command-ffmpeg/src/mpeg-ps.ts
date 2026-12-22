import { buildProbeResultFromDoc, MediaBudgetTracker, type MediaAstPlugin } from "@poe-code/mp4-ast";
import { parseMpegProgramStream } from "./mpeg-ps-input.js";

function writeTimestamp(bytes: Uint8Array, offset: number, ticks: number): void {
  const value = ((Math.round(ticks) % 2 ** 33) + 2 ** 33) % 2 ** 33;
  bytes[offset] = 0x21 | (Math.floor(value / 2 ** 30) << 1);
  bytes[offset + 1] = Math.floor(value / 2 ** 22) & 255;
  bytes[offset + 2] = (Math.floor(value / 2 ** 15) & 127) * 2 + 1;
  bytes[offset + 3] = Math.floor(value / 128) & 255;
  bytes[offset + 4] = (value & 127) * 2 + 1;
}

export const mpegProgramStreamAst: MediaAstPlugin = {
  id: "mpeg",
  formatName: "mpeg",
  formatLongName: "MPEG-1 Systems / MPEG program stream",
  extensions: ["mpg", "mpeg"],
  mimeTypes: ["video/mpeg"],
  canDemux: true,
  canMux: true,
  supportedVideoCodecs: ["mpeg1video", "mpeg2video"],
  supportedAudioCodecs: ["mp3"],
  detect: bytes => bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0xba,
  parse: parseMpegProgramStream,
  probe(bytes, options = {}) {
    return buildProbeResultFromDoc(parseMpegProgramStream(bytes, options), bytes.length, options.filename, options);
  },
  serialize(doc, options) {
    const track = doc.tracks[0];
    const video = track?.type === "video";
    const codecName = video ? "mpeg1video" : "mp3";
    if (doc.tracks.length !== 1 || !track || (!video && track.type !== "audio") ||
        track.codecDescriptions[0]?.codecName !== codecName ||
        track.codecDescriptions.some(codec => codec.codecName !== codecName) ||
        (video ? options?.videoCodec : options?.audioCodec) !== "copy") {
      throw new Error("MPEG program stream output requires one copied MP3 or MPEG-1 video stream");
    }
    const streamId = video ? 0xe0 : 0xc0;
    const budget = options?.budget ?? new MediaBudgetTracker(options?.limits);
    let payloadBytes = 0;
    let bitrate = 0;
    for (const sample of track.samples) {
      budget.checkCpu();
      payloadBytes += sample.data.byteLength;
      if (sample.duration > 0) bitrate = Math.max(bitrate, sample.data.byteLength * 8 * track.timescale / sample.duration);
    }
    // Each 2048-byte sector has a 12-byte pack and an 11-byte PES header.
    // The first sector also carries the 15-byte system header.
    const size = payloadBytes ? Math.ceil((payloadBytes + 15) / 2025) * 2048 : 0;
    budget.checkOutputBytes(size);
    budget.allocateMemory(size);
    const bytes = new Uint8Array(size);
    const view = new DataView(bytes.buffer);
    const muxRate = Math.min(0x3fffff, Math.ceil((bitrate * 1.05 + 10000) / 400));
    let sampleIndex = 0, sampleOffset = 0, remaining = payloadBytes;
    for (let sector = 0; sector < size; sector += 2048) {
      budget.checkCpu();
      const sample = track.samples[sampleIndex]!;
      view.setUint32(sector, 0x1ba);
      writeTimestamp(bytes, sector + 4, sample.dts * 90000 / track.timescale);
      bytes[sector + 9] = 0x80 | (muxRate >> 15);
      bytes[sector + 10] = (muxRate >> 7) & 255;
      bytes[sector + 11] = ((muxRate & 127) << 1) | 1;
      let offset = sector + 12;
      if (sector === 0) {
        view.setUint32(offset, 0x1bb);
        view.setUint16(offset + 4, 9);
        bytes.set(bytes.subarray(sector + 9, sector + 12), offset + 6);
        // Audio: 4096 bytes in 128-byte units. Video: 12 KiB in 1024-byte units.
        bytes.set([video ? 0 : 4, video ? 0x21 : 0x20, 0xff, streamId,
          video ? 0xe0 : 0xc0, video ? 12 : 32], offset + 9);
        offset += 15;
      }
      const capacity = sector + 2048 - offset - 11;
      const count = Math.min(remaining, capacity);
      // PTS describes the first frame starting in this PES, after any split tail.
      const first = sampleOffset === 0 ? sample :
        sample.data.byteLength - sampleOffset < count ? track.samples[sampleIndex + 1] : undefined;
      let stuffing = capacity - count + (first ? 0 : 4);
      const padding = stuffing > 16 ? stuffing : 0;
      if (padding) stuffing = 0;
      view.setUint32(offset, 0x100 + streamId);
      view.setUint16(offset + 4, (first ? 5 : 1) + stuffing + count);
      offset += 6;
      bytes.fill(255, offset, offset + stuffing);
      offset += stuffing;
      if (first) {
        writeTimestamp(bytes, offset, first.pts * 90000 / track.timescale + 45000);
        offset += 5;
      } else bytes[offset++] = 15;
      let copied = 0;
      while (copied < count) {
        budget.checkCpu();
        const data = track.samples[sampleIndex]!.data;
        const length = Math.min(count - copied, data.byteLength - sampleOffset);
        bytes.set(data.subarray(sampleOffset, sampleOffset + length), offset + copied);
        sampleOffset += length;
        copied += length;
        if (sampleOffset === data.byteLength) { sampleIndex++; sampleOffset = 0; }
      }
      remaining -= count;
      offset += count;
      if (padding) {
        view.setUint32(offset, 0x1be);
        view.setUint16(offset + 4, padding - 6);
        bytes[offset + 6] = 15;
        bytes.fill(255, offset + 7, sector + 2048);
      }
    }
    budget.checkCpu();
    return bytes;
  }
};
