import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { readHeifMetadata } from "./codecs/heif.js";
import { readHeifMetadataFromSource } from "./codecs/heif-storage.js";

const original = readFileSync(new URL("./fixtures/avif/icc_profile.avif", import.meta.url));
function box(type: string, ...parts: Uint8Array[]): Buffer {
  const payload = Buffer.concat(parts), header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length);
  header.write(type, 4);
  return Buffer.concat([header, payload]);
}
function fixture(type: string, profile: Uint8Array, primary: number | undefined, associated: boolean): Buffer {
  return Buffer.concat([
    box("ftyp", Buffer.from("avif\0\0\0\0avif")),
    box("meta", Buffer.alloc(4), ...(primary === undefined ? [] : [box("pitm", Buffer.from([0, 0, 0, 0, 0, primary]))]),
      box("iprp", box("ipco", box("colr", Buffer.from(type), profile), box("colr", Buffer.from("nclx"), Buffer.alloc(7))),
        box("ipma", Buffer.from([0, 0, 0, 0, 0, 0, 0, 1, 0, associated ? 1 : 2, 2, 1, 2]))))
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
  it(`extracts exact Pillow AVIF ICC bytes (${mode})`, async () => {
    expect(createHash("sha256").update(original).digest("hex")).toBe("08e807a6eb9a475d696d85626fd84a5b7b224e551d4e43e63115a56dbbc0c284");
    const meta = await metadata(original);
    expect(meta).toMatchObject({ width: 57, height: 57, format: "avif" });
    expect(new Uint8Array(meta.icc!)).toEqual(new Uint8Array(original.subarray(244, 3388)));
    expect(createHash("sha256").update(meta.icc!).digest("hex")).toBe("2b3aa1645779a9e634744faf9b01e9102b0c9b88fd6deced7934df86b949af7e");
  });
  it.each(["prof", "rICC"])(`reads %s alongside nclx in bounded chunks (${mode})`, async type => {
    const profile = Uint8Array.from({ length: 9000 }, (_, i) => i % 251);
    expect(new Uint8Array((await metadata(fixture(type, profile, 1, true))).icc!)).toEqual(profile);
  });
  it.each([1, 3, undefined])(`ignores profiles without primary-item association %s (${mode})`, async primary => {
    expect((await metadata(fixture("prof", Uint8Array.of(1, 2, 3), primary, false))).icc).toBeUndefined();
  });
  it(`ignores unknown, empty and truncated color properties (${mode})`, async () => {
    expect((await metadata(fixture("nclx", Uint8Array.of(1, 2, 3), 1, true))).icc).toBeUndefined();
    expect((await metadata(fixture("prof", new Uint8Array(), 1, true))).icc).toBeUndefined();
    const truncated = Buffer.from(original);
    truncated.writeUInt32BE(original.length, 232);
    expect((await metadata(truncated)).icc).toBeUndefined();
  });
}
