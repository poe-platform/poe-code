import type { AudioAst } from "@poe-code/audio-ast";

/** SoX 14.4.2 mp3_duration_ms, using the already parsed MPEG headers. */
export function mp3InfoSamples(audio: AudioAst, signal: AbortSignal): number | undefined {
  const first = audio.nodes.find(node => node.type === "MPEG");
  // Tagged duration profiles are separate from the headerless scan.
  if (!first || first.fields?.vbr) return undefined;
  const rate = audio.streams[0]!.sampleRate;
  let samples = 0, frames = 0, consumed = 0, tagBytes = 0;
  let vbr = false;
  for (const node of audio.nodes) {
    signal.throwIfAborted();
    if (node.type === "ID3") tagBytes += node.size;
    if (node.type !== "MPEG") continue;
    // libmad needs MAD_BUFFER_GUARD bytes beyond a frame. SoX's metadata
    // scan does not append that guard at EOF, unlike actual PCM decoding.
    if (node.offset + node.size + 8 > audio.data.length) break;
    samples += node.fields!.samples as number;
    consumed += node.size;
    vbr ||= node.fields!.bitrate !== first.fields!.bitrate;
    if (++frames === 25 && !vbr) {
      const milliseconds = Math.floor(samples * 1000 * (audio.data.length - tagBytes) / (rate * consumed));
      return Math.round(milliseconds * .001 * rate);
    }
  }
  const milliseconds = Math.floor(samples * 1000 / rate);
  return Math.round(milliseconds * .001 * rate);
}
