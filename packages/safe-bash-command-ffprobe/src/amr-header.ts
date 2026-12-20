import type { MediaBudgetTracker, MediaProbeResult, MediaProbeSource } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

/** Validate AMR framing without retaining packets for a fixed stream-field query. */
export async function probeAmrHeader(source: MediaProbeSource, budget: MediaBudgetTracker, signal: AbortSignal): Promise<Pick<MediaProbeResult, "streams" | "chapters"> | undefined> {
  // One reusable header buffer and its filesystem read coexist.
  budget.allocateMemory(18);
  try {
    const buffer = new Uint8Array(9);
    async function read(offset: number, length: number) {
      let filled = 0;
      while (filled < length) {
        signal.throwIfAborted(); budget.checkCpu();
        const chunk = await source.read(offset + filled, length - filled);
        signal.throwIfAborted();
        if (!chunk.length || chunk.length > length - filled) throw new Error("Truncated AMR frame");
        buffer.set(chunk, filled); filled += chunk.length;
      }
      return buffer.subarray(0, length);
    }
    const header = new TextDecoder().decode(await read(0, Math.min(9, source.size)));
    const wideband = header === "#!AMR-WB\n";
    if (!wideband && !header.startsWith("#!AMR\n")) return undefined;
    const sampleRate = wideband ? 16000 : 8000;
    const sizes = wideband ? [18, 24, 33, 37, 41, 47, 51, 59, 61, 6, 0, 0, 0, 0, 1, 1]
      : [13, 14, 16, 18, 20, 21, 27, 32, 6, 0, 0, 0, 0, 0, 0, 1];
    budget.checkStreams(1);
    let offset = wideband ? 9 : 6, frames = 0;
    while (offset < source.size) {
      const frame = (await read(offset, 1))[0]!;
      const size = sizes[(frame >>> 3) & 15]!;
      if ((frame & 0x83) || !size) throw new Error("Invalid AMR frame header");
      if (offset + size > source.size) throw new Error("Truncated AMR frame");
      budget.checkSamples(++frames);
      budget.checkDuration(frames / 50);
      offset += size;
      if (frames % 256 === 0) await yieldTurn(signal);
    }
    budget.allocateMemory(128);
    return { streams: [{ index: 0, codec_type: "audio", codec_name: wideband ? "amr_wb" : "amr_nb",
      sample_rate: String(sampleRate), channels: 1, codec_tag: "0x0000", codec_tag_string: "[0][0][0][0]",
      r_frame_rate: "0/0", avg_frame_rate: "0/0", time_base: `1/${sampleRate}`, disposition: {}
    }], chapters: [] };
  } finally { budget.releaseMemory(18); }
}
