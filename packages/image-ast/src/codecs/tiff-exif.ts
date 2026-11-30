import type { MetadataRead } from "./exif-metadata.js";

/** Relocate EXIF/GPS directories into a classic TIFF profile, never copying image strips. */
export function* tiffExifSteps(size: number, ifd: number, little: boolean, big: boolean): Generator<MetadataRead, Uint8Array | undefined, Uint8Array> {
  const limit = 16 * 1024 * 1024, countSize = big ? 8 : 2, entrySize = big ? 20 : 12, offsetSize = big ? 8 : 4;
  const chunks: { at: number; bytes: Uint8Array }[] = [];
  const seen = new Set<number>();
  let end = 8, entriesLeft = 4096;
  const fits = (at: number, length: number) => Number.isSafeInteger(at) && Number.isSafeInteger(length) && at >= 0 && length >= 0 && at <= size - length;
  const number = (bytes: Uint8Array, at: number, length: number) => {
    let value = 0;
    for (let i = 0; i < length; i++) value += bytes[at + i]! * 2 ** (8 * (little ? i : length - i - 1));
    return value;
  };
  const append = (bytes: Uint8Array) => {
    const at = end; end += bytes.length + (bytes.length % 2);
    chunks.push({ at, bytes }); return at;
  };
  function* directory(at: number, depth: number): Generator<MetadataRead, number | undefined, Uint8Array> {
    if (depth > 3 || seen.has(at) || seen.size >= 16 || !fits(at, countSize)) return;
    seen.add(at);
    const count = number(yield { position: at, length: countSize }, 0, countSize);
    if (!Number.isSafeInteger(count) || count > entriesLeft || !fits(at + countSize, count * entrySize + offsetSize)) return;
    entriesLeft -= count;
    const entries: Uint8Array[] = [];
    for (let i = 0; i < count; i++) {
      const position = at + countSize + i * entrySize;
      const raw = new Uint8Array(yield { position, length: entrySize });
      const tag = number(raw, 0, 2), type = number(raw, 2, 2), n = number(raw, 4, offsetSize);
      const pointer = tag === 34665 || tag === 34853 || tag === 40965;
      // Only subdirectory pointers belong in the profile's root. Raster and thumbnail offsets never do.
      if (depth === 0 && tag !== 34665 && tag !== 34853) continue;
      if ([273, 279, 324, 325, 330, 513, 514].includes(tag)) continue;
      const entry = new Uint8Array(12), view = new DataView(entry.buffer);
      view.setUint16(0, tag, little);
      if (pointer) {
        if (n !== 1 || (type !== 4 && type !== 13 && !(big && type === 18))) continue;
        const target = number(raw, big ? 12 : 8, type === 18 ? 8 : 4);
        if (target === 0) continue;
        const child = yield* directory(target, depth + 1);
        if (child === undefined) continue;
        view.setUint16(2, 4, little); view.setUint32(4, 1, little); view.setUint32(8, child, little);
      } else {
        const width = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8][type];
        if (!width || !Number.isSafeInteger(n) || n <= 0 || n > 0xffffffff) continue;
        const length = n * width, start = length <= offsetSize ? position + (big ? 12 : 8) : number(raw, big ? 12 : 8, offsetSize);
        // Reserve space for all remaining directory entries as well as this payload.
        if (!fits(start, length) || length > limit - end - 4096 * 12 - 128) continue;
        const payload = new Uint8Array(length);
        for (let copied = 0; copied < length; copied += 4096) {
          payload.set(yield { position: start + copied, length: Math.min(4096, length - copied) }, copied);
        }
        view.setUint16(2, type, little); view.setUint32(4, n, little);
        if (length <= 4) entry.set(payload, 8);
        else view.setUint32(8, append(payload), little);
      }
      entries.push(entry);
    }
    if (!entries.length) return;
    const bytes = new Uint8Array(2 + entries.length * 12 + 4);
    new DataView(bytes.buffer).setUint16(0, entries.length, little);
    for (const [i, entry] of entries.entries()) bytes.set(entry, 2 + i * 12);
    return append(bytes);
  }
  const root = yield* directory(ifd, 0);
  if (root === undefined) return;
  const profile = new Uint8Array(end), view = new DataView(profile.buffer);
  profile.set(little ? [73, 73] : [77, 77]); view.setUint16(2, 42, little); view.setUint32(4, root, little);
  for (const chunk of chunks) profile.set(chunk.bytes, chunk.at);
  return profile;
}
