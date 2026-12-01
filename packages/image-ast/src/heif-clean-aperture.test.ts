import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { readHeifMetadata } from "./codecs/heif.js";
import { readHeifMetadataFromSource } from "./codecs/heif-storage.js";

const original = readFileSync(new URL("./fixtures/heif/clean-aperture.heic", import.meta.url));
for (const [name, changes, expected] of [
  ["signed rational offsets", [], { width: 16, height: 16 }],
  ["rational sizes", [[316, 32], [320, 2]], { width: 16, height: 16 }],
  ["zero width denominator", [[320, 0]], undefined],
  ["zero height denominator", [[328, 0]], undefined],
  ["zero offset denominator", [[336, 0]], undefined],
  ["zero vertical denominator", [[344, 0]], undefined],
  ["zero width", [[316, 0]], undefined],
  ["fractional pixel width", [[320, 3]], undefined],
  ["negative left edge", [[332, -50]], undefined],
  ["negative top edge", [[340, -50]], undefined],
  ["right edge overflow", [[332, 50]], undefined],
  ["bottom edge overflow", [[340, 50]], undefined],
  ["oversized aperture", [[316, 65]], undefined]
] as const) {
  it(`reads clean aperture with ${name} without changing coded dimensions`, async () => {
    const bytes = Buffer.from(original);
    for (const [offset, value] of changes) bytes.writeInt32BE(value, offset);
    const buffered = readHeifMetadata(bytes);
    const retained = await readHeifMetadataFromSource({ size: bytes.length,
      async read(position, length) { return bytes.slice(position, position + length); }
    }, new AbortController().signal);
    expect(retained).toEqual(buffered);
    expect(buffered).toMatchObject({ width: 64, height: 64 });
    expect(buffered.heifCleanAperture).toEqual(expected);
  });
}
for (const absent of [false, true]) it(`ignores ${absent ? "absent" : "unassociated"} aperture`, async () => {
  const bytes = Buffer.from(original);
  if (absent) bytes.write("free", 312);
  else bytes[386] = 0;
  expect(readHeifMetadata(bytes).heifCleanAperture).toBeUndefined();
  expect((await readHeifMetadataFromSource({ size: bytes.length,
    async read(position, length) { return bytes.slice(position, position + length); }
  }, new AbortController().signal)).heifCleanAperture).toBeUndefined();
});
