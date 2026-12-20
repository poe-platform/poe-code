import type { MediaBudgetTracker, MediaProbeResult, MediaProbeSource } from "@poe-code/mp4-ast";

/** Only used for selected sample_rate/channels queries on seekable AU inputs. */
export async function probeAuHeader(source: MediaProbeSource, budget: MediaBudgetTracker): Promise<Pick<MediaProbeResult, "streams" | "chapters"> | undefined> {
  const bytes = await source.read(0, Math.min(24, source.size));
  budget.checkCpu();
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 24 || header.getUint32(0) !== 0x2e736e64) throw new Error("Invalid AU header");
  if (header.getUint32(12) !== 3) return undefined;
  const offset = header.getInt32(4);
  if (offset === 0 || offset > source.size) throw new Error("Invalid AU data bounds");
  const sampleRate = header.getUint32(16), channels = header.getUint32(20);
  if (!sampleRate || sampleRate > 0x7fffffff || !channels || channels > 65535)
    throw new Error("Invalid AU sample rate or channel count");

  // Preserve media limits using byte extents, without fetching PCM or annotations.
  const frameBytes = channels * 2;
  const payloadBytes = source.size - Math.max(24, offset);
  const size = header.getUint32(8);
  budget.checkStreams(1);
  budget.checkDuration(Math.floor(payloadBytes / frameBytes) / sampleRate);
  if (size !== 0xffffffff) budget.checkDuration(Math.floor(size / frameBytes) / sampleRate);
  const packetFrames = Math.max(1, Math.min(1024, Math.floor(sampleRate / 25)));
  budget.checkSamples(Math.ceil(payloadBytes / (packetFrames * frameBytes)));
  return { streams: [{
    index: 0, codec_type: "audio", codec_name: "pcm_s16be", codec_tag: "0x0003", codec_tag_string: "[3][0][0][0]",
    sample_rate: String(sampleRate), channels, r_frame_rate: "0/0", avg_frame_rate: "0/0",
    time_base: `1/${sampleRate}`, disposition: {}
  }], chapters: [] };
}
