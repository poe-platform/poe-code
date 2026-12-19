import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMkv, probeMkv, serializeMkv } from "./containers/mkv.js";

// Generated with native FFmpeg/libvpx-vp9 from testsrc2=s=32x24:r=5:d=1,
// setparams=color_primaries=bt2020:colorspace=bt2020nc:color_trc=smpte2084.
const hdr = readFileSync(new URL("./fixtures/vp9-hdr.webm", import.meta.url));

for (const format of ["webm", "matroska"]) {
  it(`${format} retains native HDR Colour fields and coded samples`, () => {
    const source = parseMkv(new Uint8Array(hdr));
    const colour = source.tracks[0]!.codecDescriptions[0]!.rawMkvColourBytes;
    assert.deepEqual(colour, new Uint8Array([
      0x55, 0xba, 0x81, 16, // TransferCharacteristics: SMPTE ST 2084
      0x55, 0xb1, 0x81, 9, // MatrixCoefficients: BT.2020 non-constant
      0x55, 0xbb, 0x81, 9, // Primaries: BT.2020
      0x55, 0xb9, 0x81, 1 // Range: broadcast
    ]));
    const copied = parseMkv(serializeMkv(source, { format }));
    assert.deepEqual(copied.tracks[0]!.codecDescriptions[0]!.rawMkvColourBytes, colour);
    assert.deepEqual(copied.tracks[0]!.samples.map(sample => sample.data),
      source.tracks[0]!.samples.map(sample => sample.data));
  });
}

it("does not add Colour signaling when the input has none", () => {
  const source = parseMkv(new Uint8Array(hdr));
  const track = source.tracks[0]!;
  const withoutColour = { ...source, tracks: [{ ...track, codecDescriptions: [
    { ...track.codecDescriptions[0]!, rawMkvColourBytes: undefined }
  ] }] };
  const copied = parseMkv(serializeMkv(withoutColour));
  assert.equal(copied.tracks[0]!.codecDescriptions[0]!.rawMkvColourBytes, undefined);
});

// FFmpeg n7.0.2 matroskadec.c copies these Colour values to codecpar.
it("reports native WebM HDR Colour fields without changing neighboring metadata", () => {
  const { streams: [stream], format } = probeMkv(hdr);
  assert.ok(stream);
  assert.deepEqual({
    codec_name: stream.codec_name, width: stream.width, height: stream.height,
    color_transfer: stream.color_transfer, color_space: stream.color_space,
    color_primaries: stream.color_primaries, color_range: stream.color_range
  }, {
    codec_name: "vp9", width: 32, height: 24,
    color_transfer: "smpte2084", color_space: "bt2020nc",
    color_primaries: "bt2020", color_range: "tv"
  });
  assert.equal(format.format_name, "matroska,webm");
  assert.equal(format.nb_streams, 1);
});

for (const [name, colour, expected] of [
  ["absent", undefined, [undefined, undefined, undefined, undefined]],
  ["BT.709 full range", new Uint8Array([
    0x55, 0xba, 0x81, 1, 0x55, 0xb1, 0x81, 1,
    0x55, 0xbb, 0x81, 1, 0x55, 0xb9, 0x81, 2
  ]), ["bt709", "bt709", "bt709", "pc"]],
  ["unspecified", new Uint8Array([
    0x55, 0xba, 0x81, 2, 0x55, 0xb1, 0x81, 2,
    0x55, 0xbb, 0x81, 2, 0x55, 0xb9, 0x81, 0
  ]), [undefined, undefined, undefined, undefined]]
] as const) {
  it(`reports ${name} Colour signaling`, () => {
    const doc = parseMkv(hdr), track = doc.tracks[0]!;
    const bytes = serializeMkv({ ...doc, tracks: [{ ...track, codecDescriptions: [
      { ...track.codecDescriptions[0]!, rawMkvColourBytes: colour }
    ] }] });
    const stream = probeMkv(bytes).streams[0]!;
    assert.deepEqual([stream.color_transfer, stream.color_space,
      stream.color_primaries, stream.color_range], expected);
  });
}
