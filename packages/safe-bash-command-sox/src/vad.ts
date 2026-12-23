import type { PcmAudio } from "@poe-code/audio-ast";
import { AudioMemory } from "./memory.js";
import { transformSpectrum } from "./spectrum.js";

export function vadAudio(
  pcm: PcmAudio,
  args: readonly string[],
  check: (frames: number, channels: number) => void,
  charge: (work: number) => void,
  signal?: AbortSignal,
  memory = new AudioMemory()
): PcmAudio {
  if (args.length) throw new Error("vad takes no arguments; custom settings are unsupported");
  const frames = pcm.channels[0]!.length, channels = pcm.channels.length;
  check(frames, channels);
  // SoX 14.4.2 defaults: 100 ms Hann measurements at 20 Hz, followed by
  // noise subtraction and a second transform with 150/2000 Hz lifters.
  const measurement = Math.round(pcm.sampleRate * .1);
  const transform = 2 ** Math.ceil(Math.log2(Math.max(16, measurement)));
  const cepstrumStart = Math.ceil(pcm.sampleRate / 4000);
  const cepstrumEnd = Math.min(Math.floor(pcm.sampleRate / 300), transform / 4);
  if (cepstrumEnd <= cepstrumStart)
    throw new Error("vad sample rate is too low for the default lifter frequencies");

  // Keep the exact short/silent path free of spectral and search allocations.
  charge(channels + (frames >= measurement ? frames * channels : 0));
  signal?.throwIfAborted();
  charge(0);
  let nonzero = false;
  if (frames >= measurement) {
    for (const channel of pcm.channels) {
      for (let frame = 0; frame < frames; frame++) {
        if (frame % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
        nonzero ||= channel[frame] !== 0;
      }
    }
  }
  if (!nonzero) return { ...pcm, channels: pcm.channels.map(channel => channel.subarray(0, 0)) };

  const period = Math.round(pcm.sampleRate / 20);
  const historyFrames = 20 * period + measurement;
  const spectrumStart = Math.max(1, Math.round(50 / pcm.sampleRate * transform));
  const spectrumEnd = Math.min(transform / 2, Math.round(6000 / pcm.sampleRate * transform));
  const bins = spectrumEnd - spectrumStart;
  const storageSamples = historyFrames * channels + 2 * transform + measurement + bins + channels * (2 * bins + 21);
  check(frames * channels + storageSamples, 1);
  charge(storageSamples);
  signal?.throwIfAborted();
  const storage = memory.allocate(storageSamples * 8, () => new Float64Array(storageSamples));
  let offset = 0;
  const take = (length: number) => {
    const view = storage.subarray(offset, offset + length);
    offset += length;
    return view;
  };
  const history = take(historyFrames * channels);
  const real = take(transform), imaginary = take(transform);
  const window = take(measurement), cepstrumWindow = take(bins);
  const states = pcm.channels.map(() => ({ spectrum: take(bins), noise: take(bins), measures: take(20) }));
  const means = take(channels);
  try {
    for (let i = 0; i < measurement; i++) {
      if (i % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
      window[i] = (1 - Math.cos(2 * Math.PI * i / (measurement - 1))) / Math.sqrt(measurement);
    }
    for (let i = 0; i < bins; i++) {
      if (i % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
      cepstrumWindow[i] = (1 - Math.cos(2 * Math.PI * i / (bins - 1))) / Math.sqrt(bins);
    }
    const smooth = Math.exp(-1 / 8), triggerSmooth = Math.exp(-1 / 5);
    const noiseUp = Math.exp(-1 / 2), noiseDown = Math.exp(-5);
    let cursor = 0, measureIndex = 0, boot = 0, nextMeasure = measurement;
    for (let frame = 0; frame < frames; frame++) {
      if (frame % 1024 === 0) { signal?.throwIfAborted(); charge(Math.min(1024, frames - frame) * channels); }
      let triggered = false, retainedMeasures = 0;
      for (let channel = 0; channel < channels; channel++) {
        history[cursor++] = pcm.channels[channel]![frame]!;
        if (frame + 1 !== nextMeasure) continue;
        const state = states[channel]!;
        charge(measurement + 4 * transform);
        // Native VAD measures immediately after each interleaved sample is
        // written, including the partially updated frame in multichannel audio.
        let index = (cursor + history.length - measurement * channels) % history.length;
        real.fill(0);
        for (let i = 0; i < measurement; i++, index = (index + channels) % history.length) {
          if (i % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
          real[i] = history[index]! * window[i]!;
        }
        transformSpectrum(real, imaginary, transform, charge, signal);
        const multiplier = boot >= 0 ? boot / (1 + boot) : smooth;
        for (let i = spectrumStart; i < spectrumEnd; i++) {
          if (i % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
          const bin = i - spectrumStart;
          const amplitude = Math.hypot(real[i]!, imaginary[i]!);
          state.spectrum[bin] = state.spectrum[bin]! * multiplier + amplitude * (1 - multiplier);
          const power = state.spectrum[bin]! ** 2;
          const noiseMultiplier = boot >= 0 ? 0 : power > state.noise[bin]! ? noiseUp : noiseDown;
          state.noise[bin] = state.noise[bin]! * noiseMultiplier + power * (1 - noiseMultiplier);
          real[i] = Math.sqrt(Math.max(0, power - 1.35 * state.noise[bin]!)) * cepstrumWindow[bin]!;
        }
        real.fill(0, 0, spectrumStart);
        real.fill(0, spectrumEnd, transform / 2);
        transformSpectrum(real, imaginary, transform / 2, charge, signal);
        let energy = 0;
        for (let i = cepstrumStart; i < cepstrumEnd; i++)
          energy += real[i]! ** 2 + imaginary[i]! ** 2;
        const measure = Math.max(0, 21 + Math.log(energy / (cepstrumEnd - cepstrumStart)));
        state.measures[measureIndex] = measure;
        means[channel] = means[channel]! * triggerSmooth + measure * (1 - triggerSmooth);
        triggered ||= means[channel]! >= 7;
        if (triggered) {
          // Search back one second, joining activity across gaps of at most
          // 250 ms and retaining the zero measurement preceding that activity.
          let lastTrigger = 20, lastZero = 20;
          for (let distance = 0; distance < 20; distance++) {
            const previous = state.measures[(measureIndex + 20 - distance) % 20]!;
            if (previous >= 7 && distance <= lastTrigger + 5) lastZero = lastTrigger = distance;
            else if (previous === 0 && lastTrigger >= lastZero) lastZero = distance;
          }
          retainedMeasures = Math.max(retainedMeasures, lastZero);
        }
      }
      cursor %= history.length;
      if (triggered) {
        const start = frame + 1 - measurement - retainedMeasures * period;
        const outputFrames = frames - start;
        check(outputFrames, channels);
        signal?.throwIfAborted();
        charge(0);
        if (start >= 0) return { ...pcm, channels: pcm.channels.map(channel => channel.subarray(start)) };
        check((frames + outputFrames) * channels + storageSamples, 1);
        charge(outputFrames * channels);
        return memory.allocate(outputFrames * channels * 8, () => ({ ...pcm, channels: pcm.channels.map(channel => {
          const output = new Float64Array(outputFrames);
          output.set(channel, -start);
          return output;
        }) }));
      }
      if (frame + 1 === nextMeasure) {
        nextMeasure += period;
        measureIndex = (measureIndex + 1) % 20;
        if (boot >= 0) boot = boot === 6 ? -1 : boot + 1;
      }
    }
    return { ...pcm, channels: pcm.channels.map(channel => channel.subarray(0, 0)) };
  } finally {
    memory.free([storage]);
  }
}
