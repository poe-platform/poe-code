import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMkv, probeMkv, serializeMkv } from "./containers/mkv.js";
import { readVint, writeVintSize } from "./containers/ebml.js";

it("reports native FFmpeg track dispositions and preserves them when remuxing", () => {
  const bytes = readFileSync(new URL("./fixtures/track-dispositions.mkv", import.meta.url));
  for (const input of [bytes, serializeMkv(parseMkv(bytes))]) {
    assert.deepEqual(probeMkv(input).streams.map(({ disposition: d }) =>
      [d.default, d.hearing_impaired, d.forced]), [[0, 0, 0], [1, 1, 0], [0, 0, 1]]);
  }
});

it("preserves Matroska's explicit dubbed flag independently of absent or original", () => {
  const source = parseMkv(readFileSync(new URL("./fixtures/track-dispositions.mkv", import.meta.url)));
  for (const disposition of [{}, { original: 0 }, { original: 1 }, { dub: 1 }]) {
    const output = serializeMkv({ ...source, tracks: source.tracks.map(track => ({ ...track, disposition })) });
    for (const stream of probeMkv(output).streams) {
      assert.equal(stream.disposition.original, "original" in disposition ? disposition.original : 0);
      assert.equal(stream.disposition.dub, "dub" in disposition ? 1 : 0);
    }
  }
});

it("applies Matroska defaults and reads every supported track flag independently", () => {
  const element = (id: number[], ...parts: Uint8Array[]) => {
    const payload = Buffer.concat(parts);
    return Buffer.concat([Uint8Array.from(id), writeVintSize(payload.length), payload]);
  };
  const flags = [
    [[0x88], "default"], [[0x55, 0xaa], "forced"],
    [[0x55, 0xab], "hearing_impaired"], [[0x55, 0xac], "visual_impaired"],
    [[0x55, 0xad], "descriptions"], [[0x55, 0xae], "original"],
    [[0x55, 0xaf], "comment"]
  ] as const;
  const track = (id: number, values: Uint8Array[]) => element([0xae],
    element([0xd7], Uint8Array.of(id)), element([0x83], Uint8Array.of(17)),
    element([0x86], new TextEncoder().encode("S_TEXT/UTF8")), ...values);
  const bytes = Buffer.concat([element([0x1a, 0x45, 0xdf, 0xa3]),
    element([0x18, 0x53, 0x80, 0x67], element([0x16, 0x54, 0xae, 0x6b],
      track(1, []), track(2, flags.map(([id]) => element([...id], Uint8Array.of(0)))),
      ...flags.map(([id], i) => track(i + 3, [element([...id], Uint8Array.of(1))]))))]);
  const streams = probeMkv(bytes).streams;
  for (const [index, stream] of streams.entries()) {
    for (const [flagIndex, [, name]] of flags.entries()) {
      assert.equal(stream.disposition[name] ?? 0,
        index === 1 ? 0 : name === "default" || index === flagIndex + 2 ? 1 : 0, `${index}: ${name}`);
    }
  }
});

// Native FFmpeg 7.0.2 omits FlagOriginal when both original and dub are set.
for (const { disposition, flag } of [
  { disposition: { original: 1 }, flag: 1 },
  { disposition: { dub: 1 }, flag: 0 },
  { disposition: { original: 1, dub: 1 }, flag: undefined },
  { disposition: { dub: 1, original: 1 }, flag: undefined }
]) {
  it(`stores the native Matroska FlagOriginal for ${Object.keys(disposition).join("+")}`, () => {
    const source = parseMkv(readFileSync(new URL("./fixtures/track-dispositions.mkv", import.meta.url)));
    const tracks = source.tracks.map((track, index) => index === 1
      ? { ...track, disposition: { ...track.disposition, ...disposition } } : track);
    const output = serializeMkv({ ...source, tracks });
    const flags: (number | undefined)[] = [];
    const walk = (start: number, end: number) => {
      for (let offset = start; offset < end;) {
        const id = readVint(output, offset, false)!;
        const size = readVint(output, offset + id.length, true)!;
        offset += id.length + size.length;
        const stop = size.unknownSize ? end : offset + size.value;
        assert.ok(stop <= end);
        if (id.value === 0xae) flags.push(undefined);
        if ([0x18538067, 0x1654ae6b, 0xae].includes(id.value)) walk(offset, stop);
        if (id.value === 0x55ae) flags[flags.length - 1] =
          output.subarray(offset, stop).reduce((value, byte) => value * 256 + byte, 0);
        offset = stop;
      }
    };
    walk(0, output.length);
    assert.deepEqual(flags, [undefined, flag, undefined]);
    assert.deepEqual(probeMkv(output).streams.map(({ disposition: d }) => [d.original, d.dub]),
      [[0, 0], [flag === 1 ? 1 : 0, flag === 0 ? 1 : 0], [0, 0]]);
    const actual = parseMkv(output).tracks;
    const contents = (track: typeof tracks[number]) => [track.id, track.type, track.language,
      track.samples.map(sample => [sample.pts, sample.duration, Buffer.from(sample.data)])];
    assert.deepEqual(actual.map(contents), source.tracks.map(contents));
    assert.deepEqual(actual.map(track => track.disposition), source.tracks.map((track, index) =>
      index === 1 && flag !== undefined ? { ...track.disposition, original: flag, dub: 1 - flag }
        : track.disposition));
  });
}
