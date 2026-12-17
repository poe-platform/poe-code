import { expect, it, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { processAudio } from "./process.js";
import reference from "./stat-synth-reference.json" with { type: "json" };

for (const fixture of reference.statistics) {
  it(`matches SoX 14.4.2 ${fixture.source}: ${fixture.args.join(" ")}`, () => {
    const source = reference.sources[fixture.source as keyof typeof reference.sources];
    const input = encodeWav({
      sampleRate: 8000,
      channels: source.channels.map((channel) =>
        Float64Array.from(
          { length: channel.length * source.repeat },
          (_, i) => channel[i % channel.length]! / 32768
        )
      )
    });
    const result = processAudio([input], fixture.args, {}, { maxSamples: 10000 });
    expect(result.stderr).toBe(fixture.stderr);
    expect(decodePcm(result.outputs[0]!)).toEqual(decodePcm(input));
  });
}

for (const fixture of reference.synthesis) {
  it(`matches SoX 14.4.2 synth ${fixture.args.join(" ")}`, () => {
    const result = processAudio(
      [],
      ["synth", ...fixture.args],
      { rate: 8000, bits: 32 },
      { maxSamples: 10000 }
    );
    expect(result.stderr).toBe("");
    const pcm = decodePcm(result.outputs[0]!);
    expect(pcm.channels).toHaveLength(fixture.channels);
    expect(pcm.channels[0]).toHaveLength(fixture.frames);
    for (let c = 0; c < fixture.channels; c++)
      for (let i = 0; i < fixture.indices.length; i++)
        expect(pcm.channels[c]![fixture.indices[i]!]!).toBeCloseTo(fixture.samples[c]![i]!, 7);
  });
}

it.each(["noise", "whitenoise", "tpdfnoise", "pinknoise", "brownnoise"])(
  "generates bounded nonconstant %s",
  (kind) => {
    let state = 17;
    const random = vi.spyOn(Math, "random").mockImplementation(() => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 2 ** 32;
    });
    try {
      const result = processAudio([], ["synth", "0.1", kind], { rate: 8000 }, { maxSamples: 1000 });
      const channel = decodePcm(result.outputs[0]!).channels[0]!;
      expect(channel).toHaveLength(800);
      expect(result.stderr).toBe("");
      expect(new Set(channel).size).toBeGreaterThan(100);
      expect(channel.every((value) => Number.isFinite(value) && Math.abs(value) <= 1)).toBe(true);
      const energy = channel.reduce((sum, value) => sum + value * value, 0) / channel.length;
      const difference =
        channel.slice(1).reduce((sum, value, i) => sum + (value - channel[i]!) ** 2, 0) /
        (channel.length - 1);
      if (kind === "noise" || kind === "whitenoise") expect(energy).toBeGreaterThan(0.28);
      if (kind === "tpdfnoise") expect(energy).toBeLessThan(0.2);
      if (kind === "pinknoise" || kind === "brownnoise") expect(difference).toBeLessThan(energy);
    } finally {
      random.mockRestore();
    }
  }
);

it.each(["create", "mix", "amod", "fmod"])("supports %s synthesis on a finite input", (mode) => {
  const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(16).fill(0.25)] });
  const result = processAudio(
    [input],
    ["synth", "sine", mode, "1000"],
    { bits: 32 },
    { maxSamples: 1000 }
  );
  const channel = decodePcm(result.outputs[0]!).channels[0]!;
  expect(channel).toHaveLength(16);
  expect(channel[2]).toBeCloseTo(mode === "create" ? 1 : mode === "mix" ? 0.625 : 0.25, 7);
  expect(channel[6]).toBeCloseTo(
    mode === "create" ? -1 : mode === "mix" ? -0.375 : mode === "amod" ? 0 : -0.25,
    7
  );
});

it("bounds null synthesis before allocation and requires a finite duration", () => {
  expect(() => processAudio([], ["synth", "noise"], {}, { maxSamples: 1000 })).toThrow(/duration/);
  expect(() =>
    processAudio([], ["synth", "0.1", "sine"], { rate: 100 }, { maxSamples: 1000 })
  ).toThrow(/Nyquist/);

  expect(() => processAudio([], ["synth", "100000", "noise"], {}, { maxSamples: 1000 })).toThrow(
    /sample limit/
  );
  expect(() =>
    processAudio([], ["synth", "1", "pinknoise"], {}, { maxSamples: 100000, maxWorkSamples: 100 })
  ).toThrow(/work limit/);
  expect(() =>
    processAudio(
      [],
      ["synth", "0.1", "sine", "100", "sine", "200"],
      { rate: 8000 },
      { maxSamples: 1000 }
    )
  ).toThrow(/sample limit/);
});

it("reports empty statistics without changing the empty audio", () => {
  const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(0)] });
  const result = processAudio([input], ["stats"], {}, { maxSamples: 1000 });
  expect(result.stderr).toBe("sox WARN stats: no audio\n");
  expect(decodePcm(result.outputs[0]!).channels[0]).toHaveLength(0);
});
