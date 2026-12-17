import type { PagedStorage } from "@poe-code/safe-fs/storage";
import type { BreSearchInput } from "safe-bash-regex-engine/bre-engine";
import { breSearchSymbolWidth } from "safe-bash-regex-engine/execution/protocol";
import type { Session } from "safe-bash-text-stream-engine/stream-inspection/shared";

/** Store UTF-8 codepoints and byte offsets in fixed-size entries. Byte mode
 * indexes the input directly; neither mode constructs whole-subject arrays. */
export async function regexInput(session: Session, storage: PagedStorage, start: number, byteLength: number, unicode: boolean): Promise<BreSearchInput<Promise<void>>> {
  let length = byteLength;
  let base = start;
  if (unicode) {
    base = storage.allocate(0);
    length = 0;
    const entries = new Uint8Array(12 * 1024);
    const view = new DataView(entries.buffer);
    let used = 0;
    for (let offset = 0; offset < byteLength;) {
      const bytes = await storage.read(start + offset, Math.min(16384, byteLength - offset));
      let consumed = 0;
      // Leave at most three bytes for the next window so a scalar straddling
      // the window is decoded with its continuation bytes.
      const end = offset + bytes.length === byteLength ? bytes.length : bytes.length - 3;
      while (consumed < end) {
        const step = session.step();
        if (step) await step;
        const first = bytes[consumed]!, width = breSearchSymbolWidth(bytes, consumed);
        let value = width === 1 ? first < 0x80 ? first : 0xdc00 + first : first & (1 << (7 - width)) - 1;
        for (let index = 1; index < width; index++) value = value * 64 + (bytes[consumed + index]! & 63);
        view.setUint32(used, value, true);
        view.setFloat64(used + 4, offset + consumed, true);
        used += 12;
        length++;
        consumed += width;
        if (used === entries.length) { await storage.append(entries); used = 0; }
      }
      offset += consumed;
    }
    if (used) await storage.append(entries.subarray(0, used));
  }
  let windowStart = -1;
  let bytes: Uint8Array = new Uint8Array(0);
  let view = new DataView(bytes.buffer);
  const width = unicode ? 12 : 1;
  const windowEntries = Math.floor(16384 / width);
  function* load(index: number): Generator<Promise<void>> {
    if (index >= windowStart && index < windowStart + bytes.length / width) return;
    windowStart = Math.floor(index / windowEntries) * windowEntries;
    yield storage.read(base + windowStart * width, Math.min(windowEntries, length - windowStart) * width).then(loaded => {
      bytes = loaded;
      view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    });
  }
  return {
    byteLength, length,
    *value(index) {
      if (index < 0 || index >= length) return undefined;
      yield* load(index);
      return unicode ? view.getUint32((index - windowStart) * width, true) : bytes[index - windowStart];
    },
    *boundary(index) {
      if (!unicode) return index;
      if (index === length) return byteLength;
      yield* load(index);
      return view.getFloat64((index - windowStart) * width + 4, true);
    },
  };
}
