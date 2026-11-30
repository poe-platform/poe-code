import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { readHeifMetadata } from "./codecs/heif.js";
import { readHeifMetadataFromSource } from "./codecs/heif-storage.js";
import { buildExifApp1Segment } from "./codecs/exif.js";

const original = readFileSync(new URL("./fixtures/avif/cicp-car-small.avif", import.meta.url));
function uint(value: number, size = 4): Buffer {
  const bytes = Buffer.alloc(size);
  bytes.writeUIntBE(value, 0, size);
  return bytes;
}
function box(type: string, ...parts: Uint8Array[]): Buffer {
  const data = Buffer.concat(parts);
  return Buffer.concat([uint(data.length + 8), Buffer.from(type), data]);
}
const tiff = buildExifApp1Segment({ orientation: 6, density: 144 }).subarray(6);
const xmp = Buffer.from(`<x:xmpmeta>${" ".repeat(9000)}</x:xmpmeta>`);
function fixture({ target = 1, wide = false, method = 1, reference = 0, mime = "application/rdf+xml", split = false,
  invalidOffset = false, invalidTiff = false, oversized = false, associated = true } = {}): Buffer {
  const idSize = wide ? 4 : 2;
  const exif = Buffer.concat([uint(invalidTiff ? 0xffffffff : 6), Buffer.from("Exif\0\0"), tiff]);
  const payload = Buffer.concat([exif, xmp]);
  const infos = box("iinf", uint(0), uint(2, 2),
    ...[[2, "Exif\0"], [3, `mime\0${mime}\0\0`]].map(([id, type]) =>
      box("infe", uint(wide ? 3 : 2, 1), Buffer.alloc(3), uint(Number(id), idSize), uint(0, 2), Buffer.from(String(type)))));
  const refs = box("iref", uint(wide ? 1 : 0, 1), Buffer.alloc(3),
    ...[2, 3].map(id => box(associated ? "cdsc" : "thmb", uint(id, idSize), uint(1, 2), uint(target, idSize))));
  const locations = (base: number) => box("iloc", uint(wide ? 2 : 1, 1), Buffer.alloc(3), Buffer.from([0x44, 0]), uint(2, idSize),
    ...[[2, 0, exif.length], [3, exif.length, xmp.length]].map(([id, offset, length]) => {
      const cuts = split ? [2, length! - 2] : [length!];
      let position = offset! + base;
      return Buffer.concat([uint(id!, idSize), uint(method, 2), uint(reference, 2), uint(cuts.length, 2),
        ...cuts.map(n => { const extent = Buffer.concat([uint(invalidOffset ? 0xffffffff : position), uint(oversized ? 17 * 1024 * 1024 : n)]); position += n; return extent; })]);
    }));
  const header = box("ftyp", Buffer.from("avif\0\0\0\0avif"));
  const meta = (base: number) => box("meta", uint(0), box("pitm", uint(wide ? 1 : 0, 1), Buffer.alloc(3), uint(1, idSize)),
    infos, refs, locations(base), ...(method === 1 ? [box("idat", payload)] : []));
  return Buffer.concat([header, meta(method === 0 ? header.length + meta(0).length + 8 : 0), ...(method === 1 ? [] : [box("mdat", payload)])]);
}

for (const mode of ["buffered", "stored"] as const) {
  async function metadata(bytes: Uint8Array) {
    return mode === "buffered" ? readHeifMetadata(bytes) : readHeifMetadataFromSource({
      size: bytes.length,
      async read(position, length) {
        expect(length).toBeLessThanOrEqual(4096);
        expect(position).toBeGreaterThanOrEqual(0);
        expect(position + length).toBeLessThanOrEqual(bytes.length);
        return bytes.slice(position, position + length);
      }
    }, new AbortController().signal);
  }
  it(`preserves original HDRFrame profiles (${mode})`, async () => {
    expect(createHash("sha256").update(original).digest("hex")).toBe("722ae067125be270fe783a998a243358fb54f9d2b962495e8bb1d7beeb8efafe");
    const meta = await metadata(original);
    expect(meta).toMatchObject({ format: "avif", width: 640, height: 360, depth: "ushort" });
    expect(meta.exif).toHaveLength(180);
    expect(meta.icc).toHaveLength(4344);
    expect(meta.xmp).toHaveLength(563);
    expect(createHash("sha256").update(meta.xmp!).digest("hex")).toBe("a80718c3f8f25f1b1122e2da00be3199c3bb2c0b9772328b71327fcf0bc894c8");
  });
  for (const method of [0, 1]) for (const wide of [false, true]) for (const split of [false, true]) {
    it(`reads profiles across bounded extents (${mode}, method=${method}, wide=${wide}, split=${split})`, async () => {
      const meta = await metadata(fixture({ method, wide, split }));
      expect(meta).toMatchObject({ orientation: 6, density: 144 });
      expect(new Uint8Array(meta.exif!)).toEqual(tiff);
      expect(new Uint8Array(meta.xmp!)).toEqual(new Uint8Array(xmp));
    });
  }
  it.each([{ target: 4 }, { associated: false }, { method: 2 }, { reference: 1 }, { invalidOffset: true }, { oversized: true }])(`ignores unassociated or invalid item locations %j (${mode})`, async options => {
    const meta = await metadata(fixture(options));
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
  });
  it(`rejects oversized profiles before reading their payload (${mode})`, async () => {
    const bytes = new Uint8Array(18 * 1024 * 1024);
    bytes.set(fixture({ method: 0, oversized: true }));
    await expect(metadata(bytes)).rejects.toThrow("HEIF metadata item exceeds 16 MiB");
  });
  it(`ignores metadata when the primary item is absent (${mode})`, async () => {
    const bytes = Buffer.from(original);
    bytes.write("free", 77);
    const meta = await metadata(bytes);
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
  });
  it.each(["header", "directory"])(`ignores invalid EXIF %s without losing XMP (${mode})`, async invalid => {
    const bytes = fixture();
    const start = bytes.lastIndexOf(Buffer.from("Exif\0\0")) + 6;
    if (invalid === "header") bytes[start] = 0;
    else bytes.fill(255, start + 4, start + 8);
    const meta = await metadata(bytes);
    expect(meta.exif).toBeUndefined();
    expect(new Uint8Array(meta.xmp!)).toEqual(new Uint8Array(xmp));
  });
  it(`ignores non-XMP MIME and invalid EXIF offsets (${mode})`, async () => {
    expect((await metadata(fixture({ mime: "text/plain" }))).xmp).toBeUndefined();
    expect((await metadata(fixture({ invalidTiff: true }))).exif).toBeUndefined();
  });
}
