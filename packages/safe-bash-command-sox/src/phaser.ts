import { AudioMemory } from "./memory.js";
import type { PcmAudio } from "@poe-code/audio-ast";
import { numeric } from "./parameters.js";

// Based on SoX 14.4.2 phaser.c and effects_i.c.
// Copyright (C) 1998 Juergen Mueller And Sundry Contributors.
// This source code is freely redistributable and may be used for any purpose.
// This copyright notice must be maintained. Juergen Mueller And Sundry
// Contributors are not responsible for the consequences of using this software.
export function phaserAudio(
  pcm: PcmAudio,
  args: readonly string[],
  check: (frames: number, channels?: number) => void,
  charge: (work: number) => void,
  signal?: AbortSignal,
  memory = new AudioMemory()
): PcmAudio {
  const shape = args.at(-1);
  const triangle = shape === "-t";
  const values = triangle || shape === "-s" ? args.slice(0, -1) : args;
  if (values.length > 5) throw new Error("Too many phaser parameters");
  const [gainIn, gainOut, delay, decay, speed] = [.4, .74, 3, .4, .5].map(
    (fallback, index) => {
      const value = values[index] === undefined ? fallback : numeric(values[index], "phaser parameter");
      if (value < (index === 4 ? .1 : 0) || value > [1, 1e9, 5, .99, 2][index]!)
        throw new Error("Invalid phaser parameter");
      return value;
    }
  ) as [number, number, number, number, number];
  const delayLength = Math.round(delay * .001 * pcm.sampleRate);
  const modulationLength = Math.round(pcm.sampleRate / speed);
  if (delayLength < 1 || modulationLength < 1)
    throw new Error("phaser delay and modulation must span at least one sample");
  // One shared modulation table and one delay buffer reused across channels.
  check(pcm.channels[0]!.length, pcm.channels.length);
  check(delayLength + modulationLength, 1);
  charge(modulationLength + delayLength * pcm.channels.length +
    pcm.channels[0]!.length * pcm.channels.length * 5);
  signal?.throwIfAborted();
  charge(0);
  const modulation = memory.allocate(modulationLength * 4, () => new Int32Array(modulationLength));
  const history = memory.allocate(delayLength * 8, () => new Float64Array(delayLength));
  const phase = Math.round(modulationLength / 4);
  for (let index = 0; index < modulationLength; index++) {
    if (index % 4096 === 0) { signal?.throwIfAborted(); charge(0); }
    const point = (index + phase) % modulationLength;
    let wave: number;
    if (triangle) {
      const position = point * 2 / modulationLength;
      wave = point * 4 < modulationLength ? position + .5
        : point * 4 < modulationLength * 3 ? 1.5 - position : position - 1.5;
    } else wave = (Math.sin(point / modulationLength * 2 * Math.PI) + 1) / 2;
    modulation[index] = Math.round(1 + wave * (delayLength - 1));
  }
  for (const channel of pcm.channels) {
    for (let start = 0; start < history.length; start += 4096) {
      signal?.throwIfAborted();
      charge(0);
      history.fill(0, start, start + 4096);
    }
    let delayPosition = 0;
    let modulationPosition = 0;
    for (let index = 0; index < channel.length; index++) {
      if (index % 4096 === 0) { signal?.throwIfAborted(); charge(0); }
      const value = channel[index]! * gainIn +
        history[(delayPosition + modulation[modulationPosition]!) % delayLength]! * decay;
      modulationPosition = (modulationPosition + 1) % modulationLength;
      delayPosition = (delayPosition + 1) % delayLength;
      history[delayPosition] = value;
      channel[index] = Math.round(value * gainOut * 2 ** 31) / 2 ** 31;
    }
  }
  return pcm;
}
