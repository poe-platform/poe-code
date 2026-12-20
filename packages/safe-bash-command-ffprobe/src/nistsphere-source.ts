import type { MediaAstPlugin, MediaProbeSource, MediaBudgetTracker } from "@poe-code/mp4-ast";

/** NIST declares its duration and PCM layout before the sample region. */
export async function probeNistSphereMetadata(source: MediaProbeSource, plugin: MediaAstPlugin, filename: string, budget: MediaBudgetTracker) {
  const prefix = await source.read(0, Math.min(16, source.size));
  const headerSize = Number(new TextDecoder().decode(prefix.subarray(8, 16)).trim());
  if (prefix.length < 16 || !Number.isSafeInteger(headerSize) || headerSize < 1024 || headerSize > source.size) {
    throw new Error("Invalid NIST SPHERE header length");
  }
  // The existing parser validates fields and end_head, including tag spelling.
  const result = plugin.probe(await source.read(0, headerSize), { filename, budget, decodeAudio: false });
  const stream = result.streams[0]!;
  const sampleRate = Number(stream.sample_rate);
  const frameBytes = stream.channels! * 2;
  const payloadBytes = source.size - headerSize;
  const packetFrames = 2 ** Math.floor(Math.log2(Math.max(1, Math.min(
    Math.floor(sampleRate / 10), Math.floor(0x7fffffff / frameBytes)
  ))));
  budget.checkDuration(Math.floor(payloadBytes / frameBytes) / sampleRate);
  budget.checkSamples(Math.ceil(payloadBytes / (packetFrames * frameBytes)));
  const duration = Number(stream.duration_ts) / sampleRate;
  return { ...result,
    streams: [{ ...stream, bit_rate: duration > 0 ? String(Math.round((source.size - headerSize) * 8 / duration)) : "0" }],
    format: { ...result.format, size: String(source.size),
      bit_rate: duration > 0 ? String(Math.round(source.size * 8 / duration)) : "0" }
  };
}
