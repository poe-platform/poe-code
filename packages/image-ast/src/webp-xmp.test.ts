import { expect, it } from "vitest";
import { decodeWebpImage, encodeWebpImage, readWebpMetadata } from "./codecs/webp.js";
import { decodeWebpToStorage, readWebpMetadataFromSource } from "./codecs/webp-input-storage.js";

for (const animated of [false, true]) for (const lossless of [false, true]) {
  it(`keeps a complete paged WebP XMP profile (animated=${animated}, lossless=${lossless})`, async () => {
    const profile = new Uint8Array(9001);
    profile.fill(65);
    // Preserve opaque bytes too, including the final odd byte before RIFF padding.
    profile.fill(127, 78);
    const payload = profile;
    const encoded = encodeWebpImage({ width: 1, height: animated ? 2 : 1, data: new Uint8Array(animated ? 8 : 4).fill(255), format: "webp", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false }, { lossless, ...(animated ? { pageHeight: 1 } : {}) });
    const bytes = new Uint8Array(encoded.length + 8 + payload.length + (payload.length & 1));
    bytes.set(encoded); bytes.set([88, 77, 80, 32], encoded.length);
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
    expect(retained.xmp).toEqual(profile);
    expect(retained).toEqual(readWebpMetadata(bytes));
    expect(decodeWebpImage(bytes).xmp).toEqual(profile);
    if (animated) expect(decodeWebpImage(bytes, { page: 1 }).xmp).toEqual(profile);
    const memory = new Uint8Array(1024 * 1024);
    let end = 0;
    const storage = {
      allocate(length: number) { const at = end; end += length; return at; },
      async read(at: number, length: number) { return memory.slice(at, at + length); },
      async write(at: number, data: Uint8Array) { memory.set(data, at); }
    };
    expect((await decodeWebpToStorage(source, storage, signal)).xmp).toEqual(profile);
    if (animated) expect((await decodeWebpToStorage(source, storage, signal, { page: 1 })).xmp).toEqual(profile);
    const decoded = decodeWebpImage(bytes);
    const rewritten = encodeWebpImage(decoded, { lossless, ...(animated ? { pageHeight: 1 } : {}) });
    expect(readWebpMetadata(rewritten).xmp).toEqual(profile);
    expect(new DataView(rewritten.buffer, rewritten.byteOffset).getUint32(4, true)).toBe(rewritten.length - 8);
    expect(rewritten[20]! & 4).toBe(4);
    expect(decodeWebpImage(rewritten).data).toEqual(decoded.data);
    expect(readWebpMetadata(encodeWebpImage({ ...decoded, xmp: undefined }, { lossless })).xmp).toBeUndefined();
    bytes.fill(0); borrowed.fill(0);
    expect(retained.xmp).toEqual(profile);
  });
}
