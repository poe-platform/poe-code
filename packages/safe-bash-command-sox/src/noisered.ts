import { AudioMemory } from "./memory.js";
import type { PcmAudio } from "@poe-code/audio-ast";

export function reduceSilentNoise(
  pcm: PcmAudio,
  profile: Uint8Array,
  check: (frames: number, channels: number) => void,
  charge: (work: number) => void,
  signal?: AbortSignal,
  memory = new AudioMemory()
): PcmAudio {
  if (pcm.channels.length !== 1) throw new Error("noisered supports only silent mono audio");
  const input = pcm.channels[0]!;
  // SoX 14.4.2 noisered.c flow/process_window/drain emit one half-window
  // less than the mono input. Silence stays zero regardless of the noise gate,
  // so this path needs no FFT, smoothing arrays, or overlap buffers.
  const frames = Math.max(0, input.length - 1024);
  check(input.length + frames, 1);
  charge(profile.length + input.length + frames);
  const releaseText = memory.reserve(profile.length * 4);
  const text = new TextDecoder().decode(profile).trim();
  if (!text.startsWith("Channel 0:")) throw new Error("Invalid noisered profile");
  let offset = "Channel 0:".length;
  for (let bin = 0; bin < 1025; bin++) {
    if (bin % 256 === 0) { signal?.throwIfAborted(); charge(0); }
    const comma = text.indexOf(",", offset);
    if ((bin < 1024) !== (comma >= 0)) throw new Error("Invalid noisered profile bin count");
    const value = text.slice(offset, comma < 0 ? text.length : comma).trim();
    if (!value || !Number.isFinite(Number(value))) throw new Error("Invalid noisered profile value");
    offset = comma + 1;
  }
  for (let frame = 0; frame < input.length; frame++) {
    if (frame % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
    if (input[frame] !== 0) throw new Error("noisered supports only silent mono audio");
  }
  signal?.throwIfAborted();
  charge(0);
  releaseText();
  return { sampleRate: pcm.sampleRate, channels: [memory.allocate(frames * 8, () => new Float64Array(frames))] };
}
