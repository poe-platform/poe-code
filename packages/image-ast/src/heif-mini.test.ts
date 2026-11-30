import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { readHeifMetadata, detectHeifFormat } from "./codecs/heif.js";
import { readHeifMetadataFromSource } from "./codecs/heif-storage.js";

// ExifTool 3d7a0538324e9b04aa8930201b007009491321d2, t/images/Mini.avif.
const original = readFileSync(new URL("./fixtures/avif/mini.avif", import.meta.url));
for (const mode of ["buffered", "stored"] as const) {
  async function metadata(bytes: Uint8Array) {
    return mode === "buffered" ? readHeifMetadata(bytes) : readHeifMetadataFromSource({
      size: bytes.length,
      async read(position, length) {
        expect(length).toBeLessThanOrEqual(4096);
        expect(position + length).toBeLessThanOrEqual(bytes.length);
        return bytes.slice(position, position + length);
      }
    }, new AbortController().signal);
  }
  for (const subject of ["Mini Test", "Mini Edit"]) {
    it(`reads compact AVIF profiles byte-exactly (${mode}, ${subject})`, async () => {
      expect(createHash("sha256").update(original).digest("hex")).toBe("abe5bc4a7190d5158eebf140165a6272ae97c679bbb0759f1bc5e1add5104acf");
      const bytes = Buffer.from(original);
      bytes.write(subject, bytes.indexOf("Mini Test"));
      expect(detectHeifFormat(bytes)).toBe("avif");
      const meta = await metadata(bytes);
      expect(meta).toMatchObject({ format: "avif", width: 8, height: 8, depth: "uchar", space: "srgb", compression: "av1" });
      expect(meta.exif).toBeUndefined();
      expect(meta.icc).toHaveLength(492);
      expect(meta.xmp).toHaveLength(394);
      expect(new Uint8Array(meta.icc!)).toEqual(new Uint8Array(bytes.subarray(39, 531)));
      expect(new Uint8Array(meta.xmp!)).toEqual(new Uint8Array(bytes.subarray(669)));
    });
  }
  it(`reads changed compact dimensions (${mode})`, async () => {
    const bytes = Buffer.from(original);
    bytes[26] = 8; // Seven-bit width-minus-one, independent of the AV1 bitstream.
    expect(await metadata(bytes)).toMatchObject({ width: 9, height: 8 });
  });
  it(`rejects unsupported compact header versions (${mode})`, async () => {
    const bytes = Buffer.from(original);
    bytes[24] = bytes[24]! | 0x40;
    await expect(metadata(bytes)).rejects.toThrow("Unsupported HEIF mini version");
  });
  it(`rejects a truncated compact payload (${mode})`, async () => {
    const bytes = Buffer.from(original.subarray(0, -1));
    bytes.writeUInt32BE(bytes.length - 16, 16);
    await expect(metadata(bytes)).rejects.toThrow("Truncated HEIF mini");
  });
}
