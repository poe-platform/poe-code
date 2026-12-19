import type { PcmAudio } from "@poe-code/audio-ast";

export function vadAudio(
  pcm: PcmAudio,
  args: readonly string[],
  check: (frames: number, channels: number) => void,
  charge: (work: number) => void,
  signal?: AbortSignal
): PcmAudio {
  if (args.length) throw new Error("vad takes no arguments; custom settings are unsupported");
  const frames = pcm.channels[0]!.length;
  check(frames, pcm.channels.length);
  // SoX 14.4.2 vad.c defaults: 100 ms measurement, 150/2000 Hz lifters.
  const measurement = Math.round(pcm.sampleRate * .1);
  const transform = 2 ** Math.ceil(Math.log2(Math.max(16, measurement)));
  if (Math.min(Math.floor(pcm.sampleRate / 300), transform / 4) <= Math.ceil(pcm.sampleRate / 4000))
    throw new Error("vad sample rate is too low for the default lifter frequencies");

  // No measurement can trigger before this window fills. Digital silence also
  // keeps the spectrum, cepstrum and trigger level at zero for any duration.
  // These exact cases need no FFT, search buffer, filter state or drain work.
  charge(pcm.channels.length + (frames >= measurement ? frames * pcm.channels.length : 0));
  signal?.throwIfAborted();
  charge(0);
  if (frames >= measurement) {
    for (const channel of pcm.channels) {
      for (let frame = 0; frame < frames; frame++) {
        if (frame % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
        if (channel[frame] !== 0)
          throw new Error("vad supports only digital silence or audio shorter than the first measurement");
      }
    }
  }
  return { ...pcm, channels: pcm.channels.map((channel) => channel.subarray(0, 0)) };
}
