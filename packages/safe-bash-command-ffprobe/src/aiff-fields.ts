import type { MediaBudgetTracker, MediaProbeResult, MediaProbeSource } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

/** Only COMM channel/rate projections use this path; richer requests retain the full parser. */
export async function probeAiffFields(source: MediaProbeSource, signal: AbortSignal, budget: MediaBudgetTracker): Promise<Pick<MediaProbeResult, "streams" | "chapters"> | undefined> {
  if (source.size < 12) return undefined;
  const header = await source.read(0, 12);
  if (String.fromCharCode(...header.subarray(0, 4)) !== "FORM" || String.fromCharCode(...header.subarray(8)) !== "AIFF") return undefined;
  const end = Math.min(new DataView(header.buffer, header.byteOffset, header.byteLength).getUint32(4) + 8, source.size);
  let channels = 0, sampleRate = 0, frames = 0, bits = 0, soundBytes: number | undefined, chunks = 0;
  for (let offset = 12; offset < end;) {
    signal.throwIfAborted(); budget.checkCpu();
    if (offset + 8 > source.size) return undefined;
    const chunk = await source.read(offset, 8);
    const id = String.fromCharCode(...chunk.subarray(0, 4));
    const size = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength).getUint32(4), start = offset + 8;
    // ID3 may add picture streams. Preserve the complete parser's stream enumeration.
    if (id === "ID3 " || id !== "SSND" && start + size + size % 2 > source.size) return undefined;
    if (id === "COMM") {
      if (size < 18) return undefined;
      const bytes = await source.read(start, 18);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      channels = view.getUint16(0); frames = view.getUint32(2); bits = view.getUint16(6);
      const exponent = view.getUint16(8), mantissa = view.getUint32(10) * 2 ** 32 + view.getUint32(14);
      sampleRate = Math.round(mantissa * 2 ** (exponent - 16383 - 63));
      if (exponent & 0x8000 || !Number.isSafeInteger(sampleRate) || sampleRate <= 0) return undefined;
    } else if (id === "SSND") {
      const available = Math.min(size, source.size - start);
      if (available < 8) return undefined;
      const bytes = await source.read(start, 8);
      const skip = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
      if (skip > available - 8) return undefined;
      soundBytes = available - 8 - skip;
    }
    offset = start + size + size % 2;
    if (++chunks % 256 === 0) await yieldTurn(signal);
  }
  signal.throwIfAborted(); budget.checkCpu();
  if (!channels || soundBytes === undefined || bits < 1 || bits > 32) return undefined;
  budget.checkStreams(1); budget.checkDuration(frames / sampleRate);
  const width = channels * Math.ceil(bits / 8);
  budget.checkSamples(Math.ceil(soundBytes / (Math.max(1, Math.floor(4096 / width)) * width)));
  return { streams: [{ index: 0, codec_type: "audio", codec_tag: "0x0000", codec_tag_string: "[0][0][0][0]",
    r_frame_rate: "0/0", avg_frame_rate: "0/0", time_base: `1/${sampleRate}`, disposition: {}, channels, sample_rate: String(sampleRate) }], chapters: [] };
}
