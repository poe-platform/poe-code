import assert from "node:assert/strict";
import { it } from "node:test";
import { parseMkv } from "./containers/mkv.js";
import { writeVintSize } from "./containers/ebml.js";

const element = (id: number[], ...parts: Uint8Array[]) => {
  const payload = Buffer.concat(parts);
  return Buffer.concat([Uint8Array.from(id), writeVintSize(payload.length), payload]);
};

// FFmpeg n7.0.2 matroskadec.c defaults each absent pixel display dimension.
for (const [name, unit, displayWidth, displayHeight, expected] of [
  ["absent unit and dimensions", undefined, undefined, undefined, [1, 1]],
  ["pixel unit and absent dimensions", 0, undefined, undefined, [1, 1]],
  ["only display width", undefined, 128, undefined, [2, 1]],
  ["only display height", 0, undefined, 64, [1, 2]],
  ["both pixel dimensions", 0, 96, 64, [3, 4]],
  ["explicit zero width", 0, 0, 32, [undefined, undefined]],
  ["explicit zero height", 0, 64, 0, [undefined, undefined]],
  ["centimeters", 1, 16, 9, [8, 9]],
  ["inches", 2, 16, 9, [8, 9]],
  ["centimeters without width", 1, undefined, 9, [undefined, undefined]],
  ["inches without height", 2, 16, undefined, [undefined, undefined]],
  ["unknown unit with dimensions", 4, 16, 9, [undefined, undefined]],
  ["reserved unit with dimensions", 5, 16, 9, [undefined, undefined]],
  ["display ratio", 3, 16, 9, [8, 9]],
  ["display ratio without width", 3, undefined, 9, [undefined, undefined]],
  ["display ratio without height", 3, 16, undefined, [undefined, undefined]],
  ["unknown unit", 4, undefined, undefined, [undefined, undefined]]
] as const) {
  it(`reads Matroska display geometry with ${name}`, () => {
    const video = element([0xe0],
      element([0xb0], Uint8Array.of(64)), element([0xba], Uint8Array.of(32)),
      ...(unit === undefined ? [] : [element([0x54, 0xb2], Uint8Array.of(unit))]),
      ...(displayWidth === undefined ? [] : [element([0x54, 0xb0], Uint8Array.of(displayWidth))]),
      ...(displayHeight === undefined ? [] : [element([0x54, 0xba], Uint8Array.of(displayHeight))]));
    const bytes = Buffer.concat([element([0x1a, 0x45, 0xdf, 0xa3]),
      element([0x18, 0x53, 0x80, 0x67], element([0x16, 0x54, 0xae, 0x6b], element([0xae],
        element([0xd7], Uint8Array.of(1)), element([0x83], Uint8Array.of(1)),
        element([0x86], new TextEncoder().encode("V_VP8")), video)))]);
    const track = parseMkv(bytes).tracks[0]!;
    const description = track.codecDescriptions[0]!;
    assert.deepEqual([description.sarWidth, description.sarHeight], expected);
    assert.deepEqual([track.width, track.height], [64, 32]);
  });
}
