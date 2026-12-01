import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { readImageMetadata } from "./codecs/index.js";
import { decodeTiffImage, encodeTiffImage } from "./codecs/netpbm.js";
import { decodeTiffToStorage } from "./codecs/tiff-input-storage.js";
import { readImageMetadataFromSource } from "./codecs/metadata-source.js";

import { encodeTiffFromStorage } from "./codecs/tiff-storage.js";
import { createTiffLayout } from "./codecs/tiff-layout.js";

const signal = new AbortController().signal;
function source(bytes: Uint8Array) {
  const borrowed = new Uint8Array(4096);
  return { size: bytes.length, async read(at: number, length: number) {
    expect(length).toBeLessThanOrEqual(4096);
    borrowed.fill(0); borrowed.set(bytes.subarray(at, at + length));
    return borrowed.subarray(0, length);
  } };
}
function backing() {
  const memory = new Uint8Array(256 * 1024);
  let end = 0;
  return {
    allocate(length: number) { const at = end; end += length; return at; },
    async read(at: number, length: number) { return memory.slice(at, at + length); },
    async write(at: number, bytes: Uint8Array) { memory.set(bytes, at); }
  };
}

// Independent TIFF directories: one RGB pixel per page, without the TIFF encoder.
function fixture(big: boolean, little: boolean, type: number, profiles: (Uint8Array | undefined)[]) {
  const offsetSize = big ? 8 : 4, countSize = big ? 8 : 2, entrySize = big ? 20 : 12;
  const bytes = new Uint8Array(40000), view = new DataView(bytes.buffer);
  const number = (at: number, size: number, value: number) => {
    if (size === 8) view.setBigUint64(at, BigInt(value), little);
    else if (size === 4) view.setUint32(at, value, little);
    else view.setUint16(at, value, little);
  };
  bytes.set(little ? [73, 73] : [77, 77]); number(2, 2, big ? 43 : 42);
  if (big) number(4, 2, 8);
  let at = big ? 16 : 8, previous = big ? 8 : 4;
  const entries: number[] = [];
  for (const profile of profiles) {
    number(previous, offsetSize, at);
    const tags = [[256, 1], [257, 1], [258, 8], [259, 1], [262, 2], [273, 0], [277, 3], [278, 1], [279, 3]];
    number(at, countSize, tags.length + (profile ? 1 : 0));
    const data = at + countSize + (tags.length + (profile ? 1 : 0)) * entrySize + offsetSize;
    tags[5]![1] = data;
    for (const [index, [tag, value]] of tags.entries()) {
      const p = at + countSize + index * entrySize;
      number(p, 2, tag!); number(p + 2, 2, 4); number(p + 4, offsetSize, 1); number(p + (big ? 12 : 8), 4, value!);
    }
    const p = at + countSize + tags.length * entrySize;
    if (profile) {
      entries.push(p); number(p, 2, 34675); number(p + 2, 2, type); number(p + 4, offsetSize, profile.length);
      if (profile.length <= offsetSize) bytes.set(profile, p + (big ? 12 : 8));
      else { number(p + (big ? 12 : 8), offsetSize, data + 3); bytes.set(profile, data + 3); }
    }
    bytes.set([31, 63, 127], data);
    previous = p + (profile ? entrySize : 0);
    at = data + 3 + (profile && profile.length > offsetSize ? profile.length : 0);
    if (at % 2) at++;
  }
  return { bytes: bytes.subarray(0, at), entries, number };
}

it("preserves the Pillow TIFF's exact ICC payload and unchanged RGB pixels", async () => {
  const bytes = readFileSync(new URL("./fixtures/tiff/hopper.iccprofile.tif", import.meta.url));
  const expected = Uint8Array.from(bytes.subarray(204, 3348));
  expect(createHash("sha256").update(expected).digest("hex")).toBe("3f6d674174f3804eb0dabdac90ae17486e898c5063a66f861c116ea033da8301");
  const decoded = decodeTiffImage(bytes), storage = backing();
  const retained = await decodeTiffToStorage(source(bytes), storage, signal);
  for (const image of [decoded, retained, readImageMetadata(bytes), await readImageMetadataFromSource(source(bytes), signal, undefined, backing())]) {
    expect(image.icc).toEqual(expected);
  }
  const rgba = Uint8Array.from({ length: 128 * 128 * 4 }, (_, i) => i % 4 === 3 ? 255 : bytes[3348 + Math.floor(i / 4) * 3 + i % 4]!);
  expect(decoded.data).toEqual(rgba);
  expect(await storage.read(retained.position, rgba.length)).toEqual(rgba);
});

for (const big of [false, true]) for (const little of [false, true]) for (const type of [1, 7]) {
  it(`preserves independent owned ICC bytes (big=${big}, little=${little}, type=${type})`, async () => {
    const profiles = [Uint8Array.from({ length: 9001 }, (_, i) => i % 251), Uint8Array.of(1, 2, 3, 4, 5, 6), Uint8Array.of(7, 8, 9), undefined];
    const { bytes } = fixture(big, little, type, profiles);
    const results = [];
    for (let page = 0; page < profiles.length; page++) {
      const decoded = decodeTiffImage(bytes, page), storage = backing();
      const stored = await decodeTiffToStorage(source(bytes), storage, signal, { page });
      const images = [decoded, stored, readImageMetadata(bytes, { page }), await readImageMetadataFromSource(source(bytes), signal, { page }, backing())];
      for (const image of images) expect(image.icc).toEqual(profiles[page]);
      expect(decoded.data).toEqual(Uint8Array.of(31, 63, 127, 255));
      expect(await storage.read(stored.position, 4)).toEqual(decoded.data);
      results.push(images);
    }
    bytes.fill(0);
    for (let page = 0; page < profiles.length; page++) for (const image of results[page]!) expect(image.icc).toEqual(profiles[page]);
  });

  for (const invalid of ["offset", "truncated", "oversized"] as const) {
    it(`ignores ${invalid} ICC without changing pixels (big=${big}, little=${little}, type=${type})`, async () => {
      const { bytes, entries, number } = fixture(big, little, type, [new Uint8Array(32)]);
      const p = entries[0]!;
      if (invalid === "offset") number(p + (big ? 12 : 8), big ? 8 : 4, 0xffffffff);
      else number(p + 4, big ? 8 : 4, invalid === "truncated" ? 64 : 16 * 1024 * 1024 + 1);
      const decoded = decodeTiffImage(bytes), storage = backing();
      const stored = await decodeTiffToStorage(source(bytes), storage, signal);
      expect(decoded.icc).toBeUndefined();
      expect(stored.icc).toBeUndefined();
      expect(decoded.data).toEqual(Uint8Array.of(31, 63, 127, 255));
      expect(await storage.read(stored.position, 4)).toEqual(decoded.data);
    });
  }
}

it.each([0, 2, 3, 4, 16])("ignores unsupported ICC field type %s", async type => {
  const { bytes } = fixture(false, true, type, [new Uint8Array(32)]);
  expect(decodeTiffImage(bytes).icc).toBeUndefined();
  expect((await decodeTiffToStorage(source(bytes), backing(), signal)).icc).toBeUndefined();
});

it("does not expose an empty ICC tag as a profile", async () => {
  const { bytes } = fixture(false, true, 7, [new Uint8Array()]);
  expect(readImageMetadata(bytes).icc).toBeUndefined();
  expect((await readImageMetadataFromSource(source(bytes), signal, undefined, backing())).icc).toBeUndefined();
});

it("bounds ICC allocation even when an oversized payload is fully present", async () => {
  const { bytes: header, entries } = fixture(false, true, 7, [new Uint8Array(32)]);
  const bytes = new Uint8Array(header.length + 16 * 1024 * 1024);
  bytes.set(header);
  new DataView(bytes.buffer).setUint32(entries[0]! + 4, 16 * 1024 * 1024 + 1, true);
  expect(decodeTiffImage(bytes).icc).toBeUndefined();
  expect((await decodeTiffToStorage(source(bytes), backing(), signal)).icc).toBeUndefined();
});

for (const big of [false, true]) for (const little of [false, true]) {
  it(`writes independent per-page ICC payloads (big=${big}, little=${little})`, async () => {
    const profiles = [Uint8Array.from({ length: 9001 }, (_, i) => i % 251), Uint8Array.of(1, 2, 3, 4, 5, 6), Uint8Array.of(7, 8, 9), undefined, new Uint8Array()];
    const { bytes } = fixture(big, little, 7, profiles);
    const pages = profiles.map((_, page) => decodeTiffImage(bytes, page));
    const storage = backing();
    const storedPages = await Promise.all(profiles.map((_, page) => decodeTiffToStorage(source(bytes), storage, signal, { page })));
    const options = { tiffBig: big, tiffEndian: little ? "lsb" as const : "msb" as const };
    const buffered = encodeTiffImage({ ...pages[0]!, tiffPages: pages }, options);
    const chunks = [];
    for await (const chunk of encodeTiffFromStorage({ ...storedPages[0]!, storedTiffPages: { length: pages.length, async at(index) { return storedPages[index]!; } } }, storage, signal, options)) chunks.push(chunk);
    const stored = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let at = 0;
    for (const chunk of chunks) { stored.set(chunk, at); at += chunk.length; }
    expect(stored).toEqual(buffered);
    for (let page = 0; page < pages.length; page++) {
      const decoded = decodeTiffImage(buffered, page);
      expect(decoded.icc).toEqual(profiles[page]?.length ? profiles[page] : undefined);
      expect(decoded.data).toEqual(pages[page]!.data);
    }
  });
}

it("bounds ICC output and includes the profile in TIFF offset validation", () => {
  const image = { width: 1, height: 1, hasAlpha: false, space: "srgb" as const };
  expect(() => createTiffLayout({ ...image, icc: new Uint8Array(16 * 1024 * 1024 + 1) })).toThrow("TIFF ICC profile exceeds 16 MiB");
  const offset = 0xffffffff - 512;
  expect(() => createTiffLayout(image, {}, offset)).not.toThrow();
  expect(() => createTiffLayout({ ...image, icc: new Uint8Array(512) }, {}, offset)).toThrow("classic TIFF offsets");
});
