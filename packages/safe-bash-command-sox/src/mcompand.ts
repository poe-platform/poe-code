import type { PcmAudio } from "@poe-code/audio-ast";
import { compandAudio } from "./dynamics.js";
import { AudioMemory } from "./memory.js";
import { frequency, numeric } from "./parameters.js";

export function mcompandAudio(
  pcm: PcmAudio,
  args: readonly string[],
  check: (frames: number, channels?: number) => void,
  charge: (work: number) => void,
  signal?: AbortSignal,
  memory = new AudioMemory()
): PcmAudio {
  if (args.length % 2 !== 1)
    throw new Error("Expected mcompand quoted bands separated by crossover frequencies");
  const frames = pcm.channels[0]!.length;
  const samples = frames * pcm.channels.length;
  const parseBand = (text: string) => {
    charge(text.length);
    check(2 * samples + text.length, 1);
    const parameters: string[] = [];
    for (let start = 0, end = 0; end <= text.length; end++) {
      if (end % 1024 === 0) charge(0);
      if (end === text.length || text[end] === " " || text[end] === "\t") {
        if (end > start) parameters.push(text.slice(start, end));
        start = end + 1;
        if (parameters.length > 5) break;
      }
    }
    if (parameters.length < 2 || parameters.length > 5)
      throw new Error("Expected mcompand times, transfer points, and optional gain/volume");
    if (parameters[4] !== undefined && numeric(parameters[4], "mcompand delay") !== 0)
      throw new Error("mcompand lookahead delay is unsupported");
    return parameters;
  };
  if (args.length === 1)
    return compandAudio(pcm, parseBand(args[0]!), check, charge, signal, memory);

  // Process one band at a time: retained input, sum, low/high split, and
  // compander output. Neither audio scratch nor filter state grows with bands.
  const state = 33 + 12 * pcm.channels.length;
  check(5 * samples + state, 1);
  charge(samples);
  const output = pcm.channels.map(() => memory.allocate(frames * 8, () => new Float64Array(frames)));
  let remaining = pcm;
  let previousFrequency = 0;
  for (let band = 0; band < args.length; band += 2) {
    charge(0);
    const releaseParameters = memory.reserve(args[band]!.length * 4);
    const parameters = parseBand(args[band]!);
    let low = remaining;
    let high: PcmAudio | undefined;
    if (band + 1 < args.length) {
      const hz = frequency(args[band + 1]);
      if (hz <= previousFrequency || hz >= pcm.sampleRate / 2)
        throw new Error("mcompand crossover frequencies must increase below Nyquist");
      previousFrequency = hz;
      // Square the normalized Butterworth biquad polynomials to form a
      // fourth-order Linkwitz-Riley pair, retaining its recombination phase.
      check(5 * samples + state + args[band]!.length, 1);
      charge(state + 12 * samples);
      const releaseCoefficients = memory.reserve(33 * 8);
      const omega = 2 * Math.PI * hz / pcm.sampleRate;
      const cosine = Math.cos(omega);
      const alpha = Math.sin(omega) / Math.SQRT2;
      const denominator = 1 + alpha;
      const coefficients = [
        [(1 - cosine) / 2, 1 - cosine, (1 - cosine) / 2],
        [(1 + cosine) / 2, -(1 + cosine), (1 + cosine) / 2],
        [denominator, -2 * cosine, 1 - alpha]
      ].map(polynomial => {
        const normalized = polynomial.map(value => value / denominator);
        const squared = [0, 0, 0, 0, 0];
        for (let i = 0; i < 3; i++)
          for (let j = 0; j < 3; j++) squared[i + j]! += normalized[i]! * normalized[j]!;
        return squared;
      });
      low = { ...pcm, channels: pcm.channels.map(() => memory.allocate(frames * 8, () => new Float64Array(frames))) };
      high = { ...pcm, channels: pcm.channels.map(() => memory.allocate(frames * 8, () => new Float64Array(frames))) };
      const history = memory.allocate(12 * pcm.channels.length * 8, () => new Float64Array(12 * pcm.channels.length));
      for (let c = 0; c < pcm.channels.length; c++) {
        const base = c * 12;
        for (let frame = 0; frame < frames; frame++) {
          if (frame % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
          const input = remaining.channels[c]![frame]! * 2 ** 31;
          let lo = coefficients[0]![0]! * input;
          let hi = coefficients[1]![0]! * input;
          for (let tap = 1; tap <= 4; tap++) {
            const index = (frame - tap + 4) % 4;
            lo += coefficients[0]![tap]! * history[base + index]! - coefficients[2]![tap]! * history[base + 4 + index]!;
            hi += coefficients[1]![tap]! * history[base + index]! - coefficients[2]![tap]! * history[base + 8 + index]!;
          }
          const index = frame % 4;
          history[base + index] = input;
          history[base + 4 + index] = lo;
          history[base + 8 + index] = hi;
          // Crossover emissions round to PCM32; feedback stays floating point.
          low.channels[c]![frame] = Math.max(-(2 ** 31), Math.min(2 ** 31 - 1, Math.trunc(lo + Math.sign(lo) * .5))) / 2 ** 31;
          high.channels[c]![frame] = Math.max(-(2 ** 31), Math.min(2 ** 31 - 1, Math.trunc(hi + Math.sign(hi) * .5))) / 2 ** 31;
        }
      }
      memory.free([history]);
      releaseCoefficients();
      if (remaining !== pcm) memory.free(remaining.channels);
    }
    const compressed = compandAudio(low, parameters,
      (count, channels = pcm.channels.length) => check(count * channels + (high ? 3 : 2) * samples + args[band]!.length, 1),
      charge, signal, memory);
    charge(samples);
    for (let c = 0; c < output.length; c++)
      for (let frame = 0; frame < frames; frame++) {
        if (frame % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
        const value = Math.max(-1, Math.min(1 - 2 ** -31, compressed.channels[c]![frame]!));
        output[c]![frame] = Math.max(-1, Math.min(1 - 2 ** -31, output[c]![frame]! + value));
      }
    memory.free([...low.channels, ...compressed.channels]);
    releaseParameters();
    if (high) remaining = high;
  }
  return { ...pcm, channels: output };
}
