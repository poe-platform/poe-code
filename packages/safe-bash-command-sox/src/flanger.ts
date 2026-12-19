import { AudioMemory } from "./memory.js";
import type { PcmAudio } from "@poe-code/audio-ast";
import { numeric } from "./parameters.js";

export function flangerAudio(
  pcm: PcmAudio,
  args: readonly string[],
  check: (frames: number, channels: number) => void,
  charge: (work: number) => void,
  signal?: AbortSignal,
  memory = new AudioMemory()
): PcmAudio {
  if (args.length > 8 || pcm.channels.length > 4)
    throw new Error("flanger accepts up to eight parameters and four channels");
  const [delay, depth, regen, width, speed] = [0, 2, 0, 71, .5].map(
    (fallback, index) => {
      const value = args[index] === undefined ? fallback : numeric(args[index], "flanger parameter");
      if (value < [0, 0, -95, 0, .1][index]! || value > [30, 10, 95, 100, 10][index]!)
        throw new Error("Invalid flanger parameter");
      return value;
    }
  ) as [number, number, number, number, number];
  const shape = args[5] ?? "sine";
  const phase = args[6] === undefined ? 25 : numeric(args[6], "flanger phase");
  const interpolation = args[7] ?? "linear";
  if (!shape || !["sine", "triangle"].some((name) => name.startsWith(shape)) ||
      phase < 0 || phase > 100 || !interpolation ||
      !["linear", "quadratic"].some((name) => name.startsWith(interpolation)))
    throw new Error("Invalid flanger shape, phase or interpolation");
  const triangle = "triangle".startsWith(shape);
  const quadratic = "quadratic".startsWith(interpolation);
  const minimumDelay = Math.round(delay / 1000 * pcm.sampleRate);
  const delayLength = Math.round((delay / 1000 + depth / 1000) * pcm.sampleRate) + 2;
  const period = Math.trunc(pcm.sampleRate / speed);
  if (!Number.isSafeInteger(period) || period < 1)
    throw new Error("Invalid flanger modulation period");
  const frames = pcm.channels[0]!.length;
  // Process in place and reuse one channel's delay ring. Admit live audio and
  // state together, all channel resets, and interpolation work before allocation.
  check(frames * pcm.channels.length + delayLength, 1);
  charge(pcm.channels.length * (delayLength + frames * (quadratic ? 16 : 12)));
  signal?.throwIfAborted();
  charge(0);
  const history = memory.allocate(delayLength * 8, () => new Float64Array(delayLength));
  const feedback = regen / 100;
  const dry = 1 / (1 + width / 100);
  const wet = (1 - dry) * (1 - Math.abs(feedback));
  for (let channelIndex = 0; channelIndex < pcm.channels.length; channelIndex++) {
    for (let start = 0; start < delayLength; start += 1024) {
      signal?.throwIfAborted();
      charge(0);
      history.fill(0, start, start + 1024);
    }
    const channel = pcm.channels[channelIndex]!;
    const phaseOffset = Math.round(channelIndex * period * phase / 100) + Math.round(period * .75);
    let lastDelayed = 0;
    for (let frame = 0; frame < frames; frame++) {
      if (frame % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
      // Evaluate the SoX 14.4.2 quantized LFO at the used positions instead of
      // allocating a whole period's lookup table for even a one-frame recording.
      const position = ((frame + phaseOffset) % period) / period;
      const wave = triangle
        ? 1 - Math.abs(((position + .25) % 1) * 2 - 1)
        : (Math.sin(position * 2 * Math.PI) + 1) / 2;
      const distance = Math.fround(minimumDelay + wave * (delayLength - 2 - minimumDelay));
      const whole = Math.floor(distance);
      const fraction = distance - whole;
      const cursor = frame % delayLength;
      const input = channel[frame]!;
      history[cursor] = input + lastDelayed * feedback;
      const first = history[(cursor + delayLength - whole) % delayLength]!;
      const second = history[(cursor + delayLength - whole - 1) % delayLength]!;
      let delayed = first * (1 - fraction) + second * fraction;
      if (quadratic) {
        const third = history[(cursor + delayLength - whole - 2) % delayLength]!;
        delayed = first * (fraction - 1) * (fraction - 2) / 2 +
          second * fraction * (2 - fraction) + third * fraction * (fraction - 1) / 2;
      }
      lastDelayed = delayed;
      const output = (input * dry + delayed * wet) * 2 ** 31;
      channel[frame] = Math.trunc(output + (output < 0 ? -.5 : .5)) / 2 ** 31;
    }
  }
  signal?.throwIfAborted();
  charge(0);
  return pcm;
}
