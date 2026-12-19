import { expect, it } from "vitest";
import { encodeWav, parseAudio, probeWavSource } from "./index.js";

// Recorded FFmpeg n7.0.2 INFO conversion: aliases share one key, last wins.
const cases: { tags: Record<string, string>; track: string }[] = [
  { tags: { IPRT: "03/12" }, track: "03/12" },
  { tags: { ITRK: "003" }, track: "003" },
  { tags: { IPRT: "01", ITRK: "02" }, track: "02" },
  { tags: { ITRK: "01", IPRT: "02" }, track: "02" }
];

for (const { tags, track } of cases) it(`normalizes WAV track ${JSON.stringify(tags)} with bounded header reads`, async () => {
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array([.25, -.25])] }, { tags: { ...tags, ZZZZ: "unknown" } });
  const expected = { track, ZZZZ: "unknown" };
  expect(parseAudio(bytes).tags).toEqual(expected);
  const spans: string[] = [];
  const source = { size: bytes.length, async read(offset: number, length: number) {
    expect(length).toBeLessThanOrEqual(16384);
    expect(offset + length).toBeLessThanOrEqual(bytes.length - 4);
    return bytes.slice(offset, offset + length);
  } };
  expect((await probeWavSource(source)).tags).toEqual(expected);
  await probeWavSource(source, { onTag: async tag => { spans.push(tag.key); } });
  expect(spans).toEqual([...Object.keys(tags).map(() => "track"), "ZZZZ"]);
});

it("continues writing canonical track metadata as ITRK only", () => {
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(2)] }, { tags: { track: "003" } });
  expect(parseAudio(bytes).nodes.flatMap(node => node.children ?? []).map(node => node.type)).toEqual(["ITRK"]);
});
