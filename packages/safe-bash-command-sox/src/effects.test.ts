import { expect, it } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import reference from "./effects-reference.json" with { type: "json" };
import { processAudio } from "./process.js";

const sources: Record<string, number[][]> = {
  impulse: [[12000, ...new Array<number>(511).fill(0)]],
  tone: [
    Array.from(
      { length: 2048 },
      (_, i) =>
        Math.round(6000 * Math.sin((2 * Math.PI * i) / 16)) +
        Math.round(2000 * Math.sin((2 * Math.PI * i) / 7))
    )
  ],
  steps: [
    [
      ...new Array<number>(240).fill(0),
      ...new Array<number>(240).fill(4096),
      ...new Array<number>(400).fill(0),
      ...new Array<number>(240).fill(8192),
      ...new Array<number>(400).fill(0)
    ]
  ],
  stereo: [
    [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000],
    [8000, 7000, 6000, 5000, 4000, 3000, 2000, 1000]
  ]
};

for (const fixture of reference.cases) {
  it(`matches SoX 14.4.2: ${fixture.args.join(" ")}`, () => {
    const input = encodeWav({
      sampleRate: 8000,
      channels: sources[fixture.source]!.map((ch) =>
        Float64Array.from(ch, (value) => value / 32768)
      )
    });
    const before = input.slice();
    const result = processAudio([input], fixture.args, {}, { maxSamples: 10000 });
    const pcm = decodePcm(result.outputs[0]!);
    expect(result.stderr).toBe(fixture.stderr);
    expect(input).toEqual(before);
    expect(pcm.channels).toHaveLength(fixture.channels);
    expect(pcm.channels[0]).toHaveLength(fixture.frames);
    const rateIndex = fixture.args.indexOf("rate");
    if (rateIndex >= 0) expect(pcm.sampleRate).toBe(Number(fixture.args.at(-1)));
    // The bounded FIR and native staged resampler differ at the start of an
    // upsampled clip by less than 0.1% full scale; steady-state samples use 2 LSB.
    const upsampledPitch = fixture.args[0] === "pitch" && Number(fixture.args[1]) < 0;
    for (let c = 0; c < fixture.channels; c++) {
      for (let i = 0; i < fixture.indices.length; i++) {
        expect(
          Math.abs(pcm.channels[c]![fixture.indices[i]!]! * 32768 - fixture.samples[c]![i]!)
        ).toBeLessThanOrEqual(upsampledPitch && fixture.indices[i]! < 3 ? 32 : 2);
      }
    }
  });
}
