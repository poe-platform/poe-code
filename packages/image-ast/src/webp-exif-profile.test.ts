import { expect, it } from "vitest";
import { buildExifApp1Segment } from "./codecs/exif.js";
import { decodeWebpImage, encodeWebpImage, readWebpMetadata } from "./codecs/webp.js";
import { decodeWebpToStorage, readWebpMetadataFromSource } from "./codecs/webp-input-storage.js";

for (const unitsOnly of [false, true]) for (const animated of [false, true]) for (const prefixed of [false, true]) for (const lossless of [false, true]) {
  it(`keeps a complete paged WebP EXIF profile (unitsOnly=${unitsOnly}, animated=${animated}, prefixed=${prefixed}, lossless=${lossless})`, async () => {
    const resolution = { x: 180, y: 90, unit: "inch" } as const;
    const expected = unitsOnly ? { magickUnits: "inch" } : { resolution };
    const profile = new Uint8Array(9001);
    profile.set(buildExifApp1Segment({ orientation: 6, resolution }).subarray(6));
    if (unitsOnly) {
      const view = new DataView(profile.buffer), ifd = view.getUint32(4, true);
      for (let i = 0; i < view.getUint16(ifd, true); i++) {
        const entry = ifd + 2 + i * 12;
        if (view.getUint16(entry, true) === 0x011b) view.setUint16(entry, 0, true);
      }
    }
    // Preserve opaque bytes too, including the final odd byte before RIFF padding.
    profile.fill(127, 78);
    const payload = prefixed ? Uint8Array.from([69, 120, 105, 102, 0, 0, ...profile]) : profile;
    const encoded = encodeWebpImage({ width: 1, height: animated ? 2 : 1, data: new Uint8Array(animated ? 8 : 4).fill(255), format: "webp", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false }, { lossless, ...(animated ? { pageHeight: 1 } : {}) });
    const bytes = new Uint8Array(encoded.length + 8 + payload.length + (payload.length & 1));
    bytes.set(encoded); bytes.set([69, 88, 73, 70], encoded.length);
    new DataView(bytes.buffer).setUint32(4, bytes.length - 8, true);
    new DataView(bytes.buffer).setUint32(encoded.length + 4, payload.length, true);
    bytes.set(payload, encoded.length + 8);
    const borrowed = new Uint8Array(4096);
    const source = { size: bytes.length, async read(at: number, length: number) {
      expect(length).toBeLessThanOrEqual(4096);
      borrowed.fill(0); borrowed.set(bytes.subarray(at, at + length)); return borrowed.subarray(0, length);
    } };
    const signal = new AbortController().signal;
    const retained = await readWebpMetadataFromSource(source, signal);
    expect(retained.exif).toEqual(profile);
    expect(retained).toMatchObject(expected);
    expect(retained.resolution).toEqual(unitsOnly ? undefined : resolution);
    expect(retained).toEqual(readWebpMetadata(bytes));
    expect(decodeWebpImage(bytes)).toMatchObject({ exif: profile, ...expected, orientation: 6 });
    if (animated) expect(decodeWebpImage(bytes, { page: 1 })).toMatchObject({ exif: profile, ...expected, orientation: 6 });
    const memory = new Uint8Array(1024 * 1024);
    let end = 0;
    const storage = {
      allocate(length: number) { const at = end; end += length; return at; },
      async read(at: number, length: number) { return memory.slice(at, at + length); },
      async write(at: number, data: Uint8Array) { memory.set(data, at); }
    };
    expect(await decodeWebpToStorage(source, storage, signal)).toMatchObject({ exif: profile, ...expected, orientation: 6 });
    if (animated) expect(await decodeWebpToStorage(source, storage, signal, { page: 1 })).toMatchObject({ exif: profile, ...expected, orientation: 6 });
    expect(await decodeWebpToStorage(source, storage, signal, { page: animated ? 1 : 0 }, retained)).toMatchObject({ exif: profile, ...expected, orientation: 6, width: 1, height: 1 });
    bytes.fill(0); borrowed.fill(0);
    expect(retained.exif).toEqual(profile);
    expect(retained).toMatchObject(expected);
    expect(retained.resolution).toEqual(unitsOnly ? undefined : resolution);
  });
}
