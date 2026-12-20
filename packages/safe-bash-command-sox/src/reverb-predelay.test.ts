import { describe, expect, it } from "vitest";
import { reverbAudio } from "./reverb.js";

// SoX 14.4.2 reverb.c divides milliseconds by 1000 before multiplying by
// the rate. Both half-sample boundaries below land just below the tie.
const delays = [
  { ms: 62.5, frames: 500 },
  { ms: 62.53125, frames: 500 },
  { ms: 62.5625, frames: 500 },
  { ms: 62.59375, frames: 501 },
  { ms: 62.625, frames: 501 },
  { ms: 62.6875, frames: 501 }
];

describe.each([8000, 16000].flatMap(sampleRate =>
  [1, 2].flatMap(count => [0, 100].map(depth => ({ sampleRate, count, depth })))
))("predelay at $sampleRate Hz, $count input channels, depth $depth", ({ sampleRate, count, depth }) => {
  const comb = sampleRate === 8000 ? 20 : 40;
  const outputs = depth ? 2 : count;

  it.each(delays.flatMap(({ ms, frames }) => [0, 1].map(edge => ({ ms, frames, edge }))))(
    "preserves the native onset for $ms ms at 8 kHz, endpoint +$edge",
    ({ ms, frames, edge }) => {
      const length = frames + comb + edge;
      const channels = Array.from({ length: count }, () => {
        const channel = new Float64Array(length);
        channel[0] = .5;
        return channel;
      });
      const output = reverbAudio({ sampleRate, channels },
        ["-w", "50", "50", "0", String(depth), String(ms * 8000 / sampleRate), "0"],
        () => {}, () => {});
      const expected = Array.from({ length: outputs }, (_, side) => {
        const channel = new Float64Array(length);
        // At 16 kHz the right comb starts one frame later. The aligned
        // impulse gives exactly 16106127 PCM32 units at the first response.
        if (edge && !(depth && side === 1 && sampleRate === 16000))
          channel[length - 1] = 16106127 / 2 ** 31;
        return channel;
      });
      expect(output).toEqual({ sampleRate, channels: expected });
    }
  );

  it.each([16, 17, 18])("does not drain a %i-frame clip with 17-frame predelay", length => {
    const channels = Array.from({ length: count }, () => {
      const channel = new Float64Array(length);
      channel[0] = .5;
      return channel;
    });
    const output = reverbAudio({ sampleRate, channels },
      ["--wet-only", "50", "50", "0", String(depth), String(17000 / sampleRate), "0"],
      () => {}, () => {});
    expect(output).toEqual({ sampleRate,
      channels: Array.from({ length: outputs }, () => new Float64Array(length)) });
  });
});
