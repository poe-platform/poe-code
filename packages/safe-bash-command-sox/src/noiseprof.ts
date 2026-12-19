import { AudioMemory } from "./memory.js";
import type { PcmAudio } from "@poe-code/audio-ast";

export function noiseProfile(
  pcm: PcmAudio,
  check: (frames: number, channels: number) => void,
  charge: (work: number) => void,
  maxBytes: number,
  signal?: AbortSignal,
  memory = new AudioMemory()
): Uint8Array {
  // SoX 14.4.2 noiseprof.c skips zero-power observations. Silence therefore
  // yields 1025 zero bins without needing FFT windows or accumulated spectra.
  const bins = 1025;
  check(bins, pcm.channels.length);
  let length = 0;
  for (let channel = 0; channel < pcm.channels.length; channel++)
    length += `Channel ${channel}: `.length + bins * 10 - 1;
  if (length > maxBytes) throw new Error("Output byte limit exceeded");
  charge(pcm.channels[0]!.length * pcm.channels.length + length);
  for (const channel of pcm.channels) {
    for (let frame = 0; frame < channel.length; frame++) {
      if (frame % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
      if (channel[frame] !== 0) throw new Error("noiseprof supports only silent audio");
    }
  }
  const releaseText = memory.reserve(length * 2);
  let text = "";
  for (let channel = 0; channel < pcm.channels.length; channel++) {
    signal?.throwIfAborted();
    charge(0);
    text += `Channel ${channel}: 0.000000${", 0.000000".repeat(bins - 1)}\n`;
  }
  const bytes = memory.allocate(length, () => new TextEncoder().encode(text));
  releaseText();
  return bytes;
}
