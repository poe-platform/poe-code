import { AudioMemory } from "./memory.js";
import { concat, type PcmAudio } from "@poe-code/audio-ast";

export type CombineMode = "concatenate" | "sequence" | "mix" | "mix-power" | "merge" | "multiply";

export function combineAudio(
  inputs: PcmAudio[],
  mode: CombineMode,
  check: (frames: number, channels: number) => void,
  charge: (samples: number) => void,
  memory = new AudioMemory()
): { streams: PcmAudio[]; clipped: number } {
  const first = inputs[0]!;
  if (mode === "concatenate") {
    const errors: string[] = [];
    if (inputs.some(input => input.sampleRate !== first.sampleRate))
      errors.push("Input files must have the same sample-rate");
    if (inputs.some(input => input.channels.length !== first.channels.length))
      errors.push("Input files must have the same # channels");
    if (errors.length) throw new AggregateError(errors, errors.join("\n"));
  }
  if (mode === "sequence" || mode === "concatenate") {
    const groups: PcmAudio[][] = [];
    for (const input of inputs) {
      const group = groups.at(-1),
        previous = group?.[0];
      if (
        mode === "sequence" &&
        previous &&
        (previous.sampleRate !== input.sampleRate ||
          previous.channels.length !== input.channels.length)
      )
        groups.push([input]);
      else if (group) group.push(input);
      else groups.push([input]);
    }
    const streams = groups.map((group) => {
      const frames = group.reduce((sum, input) => sum + input.channels[0]!.length, 0);
      check(frames, group[0]!.channels.length);
      charge(frames * group[0]!.channels.length);
      return memory.allocate(frames * group[0]!.channels.length * 8, () => concat(group));
    });
    return { streams, clipped: 0 };
  }
  if (inputs.length < 2) throw new Error("Combining requires at least two input files");
  const frames = Math.max(...inputs.map((input) => input.channels[0]!.length));
  const channels =
    mode === "merge"
      ? inputs.reduce((sum, input) => sum + input.channels.length, 0)
      : Math.max(...inputs.map((input) => input.channels.length));
  check(frames, channels);
  charge(frames * channels * inputs.length);
  const result = Array.from({ length: channels }, () => memory.allocate(frames * 8, () => new Float64Array(frames)));
  let clipped = 0;
  if (mode === "merge") {
    let channel = 0;
    for (const input of inputs)
      for (const samples of input.channels) result[channel++]!.set(samples);
  } else {
    for (let c = 0; c < channels; c++)
      for (let frame = 0; frame < frames; frame++) {
        if (frame % 4096 === 0) charge(0);
        let sample = mode === "multiply" ? 1 : 0;
        for (const input of inputs) {
          const value = input.channels[c]?.[frame] ?? 0;
          if (mode === "multiply") {
            // SoX rounds each product to PCM32, with half samples away from zero.
            const product = sample * value * 2 ** 31;
            sample = Math.trunc(product + Math.sign(product) * .5) / 2 ** 31;
          } else sample += value;
          // Clip before a later input can attenuate or cancel the result.
          if (sample < -1 || sample >= 1) {
            clipped++;
            sample = Math.max(-1, Math.min(1 - 2 ** -31, sample));
          }
        }
        result[c]![frame] = sample;
      }
  }
  return { streams: [{ sampleRate: first.sampleRate, channels: result }], clipped };
}

export function outputFilename(name: string, number: number): string {
  let result = "",
    substituted = false;
  for (let i = 0; i < name.length; i++) {
    if (name[i] === "%") {
      i++;
      let width = 2;
      if (name[i] !== undefined && name[i]! >= "1" && name[i]! <= "9")
        width = Number(name[i++]);
      if (name[i] === "n") {
        result += String(number).padStart(width, "0");
        substituted = true;
        continue;
      }
    }
    result += name[i] ?? "";
  }
  if (substituted) return result;
  const dot = result.lastIndexOf(".");
  const position = dot > result.lastIndexOf("/") + 1 ? dot : result.length;
  return result.slice(0, position) + String(number).padStart(3, "0") + result.slice(position);
}
