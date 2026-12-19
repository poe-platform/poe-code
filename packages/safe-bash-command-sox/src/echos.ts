import { AudioMemory } from "./memory.js";
import type { PcmAudio } from "@poe-code/audio-ast";
import { numeric } from "./parameters.js";

// Based on SoX 14.4.2 echos.c.
// Copyright (C) 1998 Juergen Mueller And Sundry Contributors.
// This source code is freely redistributable and may be used for any purpose.
// This copyright notice must be maintained. Juergen Mueller And Sundry
// Contributors are not responsible for the consequences of using this software.
export function echosAudio(
  pcm: PcmAudio,
  args: string[],
  admit: (frames: number, channels: number) => void,
  charge: (samples: number) => void,
  signal?: AbortSignal,
  memory = new AudioMemory()
): { pcm: PcmAudio; clipped: number } {
  if (args.length < 4 || args.length > 16 || args.length % 2)
    throw new Error("echos expects gains and one to seven delay/decay pairs");
  // SoX stores its parameters as floats and truncates delays to whole samples.
  const values = args.map((value) => Math.fround(numeric(value, "echos parameter")));
  const [gainIn, gainOut] = values as [number, number, ...number[]];
  if (!values.every(Number.isFinite) || gainIn < 0 || gainIn > 1 || gainOut < 0)
    throw new Error("Invalid echos gain");
  const delays: number[] = [];
  const decays: number[] = [];
  let stateFrames = 0;
  for (let i = 2; i < values.length; i += 2) {
    const delay = Math.trunc((values[i]! * pcm.sampleRate) / 1000);
    const decay = values[i + 1]!;
    if (!Number.isSafeInteger(delay) || delay < 1 || delay > 2560000 || decay < 0 || decay > 1)
      throw new Error("Invalid echos delay or decay");
    delays.push(delay);
    decays.push(decay);
    stateFrames += delay;
  }
  const frames = pcm.channels[0]!.length + stateFrames;
  // Output includes the entire drain. Admit all channel state, output allocation,
  // and the three tap traversals per sample before allocating either buffer.
  admit(frames, pcm.channels.length);
  charge(pcm.channels.length * (stateFrames + frames * (1 + 3 * delays.length)));
  signal?.throwIfAborted();
  charge(0);
  let clipped = 0;
  const channels = pcm.channels.map((input) => {
    const state = delays.map((delay) => memory.allocate(delay * 8, () => new Float64Array(delay)));
    const positions = delays.map(() => 0);
    const output = memory.allocate(frames * 8, () => new Float64Array(frames));
    for (let start = 0; start < frames; start += 1024) {
      signal?.throwIfAborted();
      charge(0);
      for (let frame = start; frame < Math.min(frames, start + 1024); frame++) {
        const sample = input[frame] ?? 0;
        let value = sample * gainIn;
        for (let tap = 0; tap < delays.length; tap++)
          value += state[tap]![positions[tap]!]! * decays[tap]!;
        // echos.c quantizes and clips at 24 bits, even for PCM32 output.
        const scaled = Math.trunc(value * gainOut * 8388608);
        if (scaled < -8388608 || scaled > 8388607) clipped++;
        output[frame] = Math.max(-8388608, Math.min(8388607, scaled)) / 8388608;
        // Match the upstream forward update: each later tap sees the preceding
        // tap's newly stored value, before any ring position advances.
        for (let tap = 0; tap < delays.length; tap++)
          state[tap]![positions[tap]!] = sample + (tap ? state[tap - 1]![positions[tap - 1]!]! : 0);
        for (let tap = 0; tap < delays.length; tap++)
          positions[tap] = (positions[tap]! + 1) % delays[tap]!;
      }
    }
    memory.free(state);
    return output;
  });
  return { pcm: { ...pcm, channels }, clipped };
}
