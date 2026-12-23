import type { PcmAudio } from "@poe-code/audio-ast";
import { AudioMemory } from "./memory.js";
import { seconds } from "./parameters.js";

export function spliceAudio(
  pcm: PcmAudio,
  args: readonly string[],
  check: (frames: number) => void,
  charge: (work: number) => void,
  checkOutput: (samples: number) => void,
  memory: AudioMemory
): PcmAudio {
  if (!args.length) return pcm;
  if (args.length !== 1 || args[0]!.startsWith("-") || args[0]!.includes(","))
    throw new Error("splice supports one position with the default crossfade");
  const position = Math.round(seconds(args[0], pcm.sampleRate) * pcm.sampleRate);
  const length = pcm.channels[0]!.length;
  const count = pcm.channels.length;
  const search = Math.round(pcm.sampleRate * .01);
  const overlap = Math.floor(Math.max(search + 4, 16) / 8) * 8;
  const start = position - overlap;
  if (!Number.isSafeInteger(position) || start < 0 || position + overlap + search >= length)
    throw new Error("Invalid splice position: a complete crossfade window is required");
  check(2 * overlap + search);
  charge((Math.max(1, search) * overlap + length) * count);

  // Compare all channels together, in interleaved sample order, so they keep
  // the same alignment. Exact ties retain the earliest candidate.
  let best = 0;
  let least = Infinity;
  for (let offset = 0; offset < Math.max(1, search); offset++) {
    let difference = 0;
    for (let frame = 0; frame < overlap; frame++) {
      if (frame % 1024 === 0) charge(0);
      for (const channel of pcm.channels) {
        const delta = channel[start + frame]! - channel[position + offset + frame]!;
        difference += delta * delta;
      }
    }
    if (difference < least) {
      least = difference;
      best = offset;
    }
  }
  const removed = overlap + best;
  const size = length - removed;
  check(size);
  checkOutput(size * count);
  return {
    ...pcm,
    channels: pcm.channels.map(channel => {
      charge(0);
      const output = memory.allocate(size * 8, () => new Float64Array(size));
      output.set(channel.subarray(0, start));
      for (let frame = 0; frame < overlap; frame++) {
        if (frame % 1024 === 0) charge(0);
        const fadeIn = .5 - .5 * Math.cos(frame * (Math.PI / overlap));
        const sample = (channel[start + frame]! * (1 - fadeIn) +
          channel[position + best + frame]! * fadeIn) * 2 ** 31;
        // SoX rounds the crossfade to its internal signed PCM32 precision.
        output[start + frame] = Math.trunc(sample + Math.sign(sample) * .5) / 2 ** 31;
      }
      output.set(channel.subarray(position + removed), position);
      return output;
    })
  };
}
