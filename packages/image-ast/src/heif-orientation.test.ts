import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { readHeifMetadata } from "./codecs/heif.js";
import { readHeifMetadataFromSource } from "./codecs/heif-storage.js";
import { heifFixtures } from "./heif-fixtures.js";
import { buildExifApp1Segment } from "./codecs/exif.js";

function box(type: string, ...parts: Uint8Array[]): Buffer {
  const payload = Buffer.concat(parts), header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length);
  header.write(type, 4);
  return Buffer.concat([header, payload]);
}

function fixture(rotation: number, axis: number, associations: number[], exifOrientation?: number): Buffer {
  const extent = Buffer.alloc(12);
  extent.writeUInt32BE(3, 4);
  extent.writeUInt32BE(2, 8);
  const exifBoxes: Buffer[] = [];
  if (exifOrientation !== undefined) {
    const offset = Buffer.alloc(4);
    offset.writeUInt32BE(6);
    const exif = Buffer.concat([offset, buildExifApp1Segment({ orientation: exifOrientation })]);
    const location = Buffer.from([1, 0, 0, 0, 0x44, 0, 0, 1, 0, 3, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
    location.writeUInt32BE(exif.length, 20);
    exifBoxes.push(
      box("iinf", Buffer.from([0, 0, 0, 0, 0, 1]), box("infe", Buffer.from([2, 0, 0, 0, 0, 3, 0, 0]), Buffer.from("Exif\0"))),
      box("iref", Buffer.alloc(4), box("cdsc", Buffer.from([0, 3, 0, 1, 0, 1]))),
      box("iloc", location), box("idat", exif)
    );
  }
  return Buffer.concat([
    box("ftyp", Buffer.from("avif\0\0\0\0avif")),
    box("meta", Buffer.alloc(4), box("pitm", Buffer.from([0, 0, 0, 0, 0, 1])),
      box("iprp", box("ipco", box("ispe", extent), box("irot", Uint8Array.of(rotation)), box("imir", Uint8Array.of(axis))),
        box("ipma", Buffer.from([0, 0, 0, 0, 0, 0, 0, 2, 0, 1, associations.length, ...associations,
          0, 2, 2, 2, 3]))), ...exifBoxes)
  ]);
}

async function metadata(bytes: Uint8Array) {
  const buffered = readHeifMetadata(bytes);
  expect(await readHeifMetadataFromSource({
    size: bytes.length,
    async read(position, length) { return bytes.slice(position, position + length); }
  }, new AbortController().signal)).toEqual(buffered);
  return buffered;
}

it("retains raw dimensions and both transforms of the original Pillow AVIF", async () => {
  const bytes = readFileSync(new URL("./fixtures/avif/rot1mir1.avif", import.meta.url));
  expect(await metadata(bytes)).toMatchObject({ format: "avif", width: 427, height: 640, orientation: 7 });
});

it("leaves plain AVIF metadata unchanged", async () => {
  expect(await metadata(Buffer.from(heifFixtures.avif, "base64"))).toMatchObject({ format: "avif", width: 70, height: 46 });
  expect((await metadata(Buffer.from(heifFixtures.avif, "base64")))).not.toHaveProperty("orientation");
});

for (const [axis, rotateThenMirror, mirrorThenRotate] of [
  [0, [4, 5, 2, 7], [4, 7, 2, 5]],
  [1, [2, 7, 4, 5], [2, 5, 4, 7]]
] as const) {
  for (let rotation = 0; rotation < 4; rotation++) {
    it(`composes rotation ${rotation} then mirror ${axis} in association order`, async () => {
      expect(await metadata(fixture(rotation, axis, [1, 2, 3]))).toMatchObject({ width: 3, height: 2, orientation: rotateThenMirror[rotation] });
    });
    it(`composes mirror ${axis} then rotation ${rotation} in association order`, async () => {
      expect(await metadata(fixture(rotation, axis, [1, 3, 2]))).toMatchObject({ width: 3, height: 2, orientation: mirrorThenRotate[rotation] });
    });
  }
  it(`reads mirror ${axis} without rotation`, async () => {
    expect(await metadata(fixture(3, axis, [1, 3]))).toMatchObject({ orientation: axis === 0 ? 4 : 2 });
  });
}

it("ignores transforms associated only with another item", async () => {
  expect(await metadata(fixture(3, 0, [1]))).not.toHaveProperty("orientation");
});

it.each([0, 1, 2, 3])("retains rotation %s without a mirror", async rotation => {
  expect(await metadata(fixture(rotation, 1, [1, 2]))).toMatchObject({ orientation: [1, 8, 3, 6][rotation] });
});

it("preserves primary-item transforms when EXIF also specifies an orientation", async () => {
  expect(await metadata(fixture(3, 0, [1, 2, 3], 1))).toMatchObject({ orientation: 7 });
  expect(await metadata(fixture(0, 0, [1, 2], 6))).toMatchObject({ orientation: 1 });
});

it("retains EXIF orientation when there are no associated transforms", async () => {
  expect(await metadata(fixture(3, 0, [1], 6))).toMatchObject({ orientation: 6 });
});
