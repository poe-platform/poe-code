import { ircamLittleEndianHeader, type MediaBudgetTracker, type MediaProbeResult, type MediaProbeSource } from "@poe-code/mp4-ast";

/** Fixed stream fields need only the IRCAM header and the seekable input size. */
export async function probeIrcamHeader(source: MediaProbeSource, budget: MediaBudgetTracker): Promise<Pick<MediaProbeResult, "streams" | "chapters">> {
  const bytes = await source.read(0, Math.min(16, source.size));
  budget.checkCpu();
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const littleEndian = ircamLittleEndianHeader(bytes);
  if (source.size < 1024 || bytes.length < 16 || littleEndian === undefined)
    throw new Error("Invalid IRCAM header");
  const rate = header.getFloat32(4, littleEndian);
  // Match lrintf: round halfway sample rates to the nearest even integer.
  const sampleRate = rate % 1 === 0.5 ? 2 * Math.round(rate / 2) : Math.round(rate);
  const channels = header.getUint32(8, littleEndian);
  const encoding = header.getUint32(12, littleEndian);
  const codec = encoding === 2 ? `pcm_s16${littleEndian ? "le" : "be"}`
    : encoding === 4 ? `pcm_f32${littleEndian ? "le" : "be"}`
    : encoding === 0x20001 ? "pcm_mulaw" : encoding === 0x10001 ? "pcm_alaw" : undefined;
  if (!codec) throw new Error("Unsupported IRCAM audio encoding");
  if (!Number.isSafeInteger(sampleRate) || sampleRate <= 0 || sampleRate > 0xffffffff || channels === 0 || channels > 65535)
    throw new Error("Invalid raw audio sample rate or channel count");
  const frameBytes = channels * (encoding === 2 ? 2 : encoding === 4 ? 4 : 1);
  const dataSize = source.size - 1024, duration = Math.floor(dataSize / frameBytes);
  budget.checkStreams(1);
  budget.checkDuration(duration / sampleRate);
  // Retain both admission checks made by the raw PCM parser and IRCAM demuxer.
  const rawPacketFrames = 2 ** Math.floor(Math.log2(Math.max(1, Math.min(Math.floor(sampleRate / 10), Math.floor(0x7fffffff / frameBytes)))));
  budget.checkSamples(Math.ceil(dataSize / (rawPacketFrames * frameBytes)));
  const packetFrames = Math.max(1, Math.min(1024, Math.floor(sampleRate / 25)));
  budget.checkSamples(Math.ceil(dataSize / (packetFrames * frameBytes)));
  return { streams: [{
    index: 0, codec_tag: "0x0000", codec_tag_string: "[0][0][0][0]", codec_type: "audio", codec_name: codec, sample_rate: String(sampleRate), channels, duration_ts: duration,
    r_frame_rate: "0/0", avg_frame_rate: "0/0", time_base: `1/${sampleRate}`, disposition: {}
  }], chapters: [] };
}
