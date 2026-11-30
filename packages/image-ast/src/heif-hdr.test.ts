import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { readHeifMetadata } from "./codecs/heif.js";
import { readHeifMetadataFromSource } from "./codecs/heif-storage.js";

const original = readFileSync(new URL("./fixtures/avif/cicp-car-small.avif", import.meta.url));
function box(type: string, ...parts: Uint8Array[]): Buffer {
  const payload = Buffer.concat(parts), header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length);
  header.write(type, 4);
  return Buffer.concat([header, payload]);
}
function fixture(primary: number | undefined, flag = 128, colorLength = 7, lightLength = 4): Buffer {
  return Buffer.concat([
    box("ftyp", Buffer.from("avif\0\0\0\0avif")),
    box("meta", Buffer.alloc(4), ...(primary === undefined ? [] : [box("pitm", Buffer.from([0, 0, 0, 0, 0, primary]))]),
      box("iprp", box("ipco",
        box("colr", Buffer.from("nclx"), Buffer.from([0, 9, 0, 16, 0, 0, flag]).subarray(0, colorLength)),
        box("clli", Buffer.from([3, 1, 0, 75]).subarray(0, lightLength))),
        box("ipma", Buffer.from([0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 2, 129, 2]))))
  ]);
}
for (const mode of ["buffered", "stored"] as const) {
  async function metadata(bytes: Uint8Array) {
    return mode === "buffered" ? readHeifMetadata(bytes) : readHeifMetadataFromSource({
      size: bytes.length,
      async read(position, length) {
        expect(length).toBeLessThanOrEqual(4096);
        return bytes.slice(position, position + length);
      }
    }, new AbortController().signal);
  }
  it(`reads original HDR properties alongside ICC (${mode})`, async () => {
    expect(createHash("sha256").update(original).digest("hex")).toBe("722ae067125be270fe783a998a243358fb54f9d2b962495e8bb1d7beeb8efafe");
    const meta = await metadata(original);
    expect(meta).toMatchObject({ width: 640, height: 360, properties: { "heic:cicp": "9/16/0/1", "heic:clli": "769,75" } });
    expect(meta.icc?.length).toBeGreaterThan(0);
  });
  it.each([undefined, 2])(`requires primary association %s (${mode})`, async primary => {
    expect((await metadata(fixture(primary))).properties).toBeUndefined();
  });
  it.each([0, 127, 128, 255])(`reads only the full-range flag bit %s (${mode})`, async flag => {
    expect((await metadata(fixture(1, flag))).properties).toEqual({ "heic:cicp": `9/16/0/${flag >>> 7}`, "heic:clli": "769,75" });
  });
  it(`rejects truncated fields without reading into the next box (${mode})`, async () => {
    for (let length = 0; length < 7; length++)
      expect((await metadata(fixture(1, 128, length))).properties).toEqual({ "heic:clli": "769,75" });
    for (let length = 0; length < 4; length++)
      expect((await metadata(fixture(1, 128, 7, length))).properties).toEqual({ "heic:cicp": "9/16/0/1" });
  });
}
