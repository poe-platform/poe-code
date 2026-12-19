import { AudioMemory } from "./memory.js";
import type { PcmAudio } from "@poe-code/audio-ast";
import { numeric } from "./parameters.js";

// Based on SoX 14.4.2 chorus.c and effects_i.c (wave table generation).
// Copyright (C) 1998 Juergen Mueller And Sundry Contributors.
// This source code is freely redistributable and may be used for any purpose.
// This copyright notice must be maintained. Juergen Mueller And Sundry
// Contributors are not responsible for the consequences of using this software.
export function chorusAudio(
  pcm: PcmAudio,
  args: readonly string[],
  bound: (frames: number, channels: number) => void,
  charge: (samples: number) => void,
  checkOutput: (samples: number) => void,
  signal?: AbortSignal,
  memory = new AudioMemory()
): { pcm: PcmAudio; clipped: number } {
  if (args.length < 7 || args.length > 37 || (args.length - 2) % 5)
    throw new Error("chorus expects gains and one to seven delay/decay/speed/depth/shape groups");
  const gainIn = Math.fround(numeric(args[0], "chorus input gain"));
  const gainOut = Math.fround(numeric(args[1], "chorus output gain"));
  if (gainIn < 0 || gainIn > 1 || gainOut < 0 || !Number.isFinite(gainOut))
    throw new Error("Invalid chorus gain");
  const voices: {
    samples: number; depthSamples: number; period: number; decay: number; triangle: boolean;
  }[] = [];
  let delayLength = 0;
  for (let i = 2; i < args.length; i += 5) {
    const delay = Math.fround(numeric(args[i], "chorus delay"));
    const decay = Math.fround(numeric(args[i + 1], "chorus decay"));
    const speed = Math.fround(numeric(args[i + 2], "chorus speed"));
    const depth = Math.fround(numeric(args[i + 3], "chorus depth"));
    const shape = args[i + 4];
    if (delay < 20 || delay > 100 || decay < 0 || decay > 1 ||
        speed < .1 || speed > 5 || depth < 0 || depth > 10 ||
        (shape !== "-s" && shape !== "-t"))
      throw new Error("Invalid chorus delay, decay, speed, depth or shape");
    const samples = Math.trunc(Math.fround(delay + depth) * pcm.sampleRate / 1000);
    const depthSamples = Math.trunc(depth * pcm.sampleRate / 1000);
    const period = Math.trunc(pcm.sampleRate / speed);
    if (!Number.isSafeInteger(samples) || samples < 1 || !Number.isSafeInteger(period) || period < 1)
      throw new Error("Invalid chorus delay or modulation period at this sample rate");
    voices.push({ samples, depthSamples, period, decay, triangle: shape === "-t" });
    delayLength = Math.max(delayLength, samples);
  }
  const inputFrames = pcm.channels[0]!.length;
  const frames = inputFrames + delayLength;
  // All live input/output samples and one reusable channel ring share the budget.
  // Evaluate only used LFO positions: no period-sized lookup allocation or setup.
  bound((inputFrames + frames) * pcm.channels.length + delayLength, 1);
  checkOutput(frames * pcm.channels.length);
  charge(pcm.channels.length * (delayLength + frames * (1 + 8 * voices.length)));
  signal?.throwIfAborted();
  charge(0);
  const history = memory.allocate(delayLength * 4, () => new Float32Array(delayLength));
  let clipped = 0;
  const channels = pcm.channels.map((input) => {
    for (let start = 0; start < delayLength; start += 1024) {
      signal?.throwIfAborted();
      charge(0);
      history.fill(0, start, start + 1024);
    }
    const output = memory.allocate(frames * 8, () => new Float64Array(frames));
    for (let start = 0; start < frames; start += 1024) {
      signal?.throwIfAborted();
      charge(0);
      for (let frame = start; frame < Math.min(frames, start + 1024); frame++) {
        const cursor = frame % delayLength;
        const sample = Math.fround((input[frame] ?? 0) * 8388608);
        let value = Math.fround(sample * gainIn);
        for (const voice of voices) {
          const point = (frame + (voice.triangle ? Math.round(.75 * voice.period) : 0)) % voice.period;
          let wave: number;
          if (voice.triangle) {
            const position = point * 2 / voice.period;
            const quarter = Math.floor(4 * point / voice.period);
            wave = quarter === 0 ? position + .5 : quarter === 3 ? position - 1.5 : 1.5 - position;
          } else wave = (Math.sin(point / voice.period * 2 * Math.PI) + 1) / 2;
          const distance = voice.triangle
            ? wave * 2 * voice.depthSamples + voice.samples - 1 - 2 * voice.depthSamples
            : wave * voice.depthSamples;
          const offset = Math.trunc(distance + (distance < 0 ? -.5 : .5));
          value = Math.fround(value + Math.fround(
            history[(delayLength + cursor - offset) % delayLength]! * voice.decay
          ));
        }
        const scaled = Math.trunc(Math.fround(value * gainOut));
        if (scaled < -8388608 || scaled > 8388607) clipped++;
        output[frame] = Math.max(-8388608, Math.min(8388607, scaled)) / 8388608;
        history[cursor] = sample;
      }
    }
    return output;
  });
  signal?.throwIfAborted();
  charge(0);
  return { pcm: { ...pcm, channels }, clipped };
}
