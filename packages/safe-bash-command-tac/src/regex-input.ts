import type { PagedStorage } from "@poe-code/safe-fs/storage";
import type { BreSearchInput } from "safe-bash-regex-engine/bre-engine";
import { breSearchSymbolWidth } from "safe-bash-regex-engine/execution/protocol";
import type { Session } from "safe-bash-text-stream-engine/stream-inspection/shared";

export async function regexInput(session: Session, storage: PagedStorage, start: number, byteLength: number, unicode: boolean, asciiPrefix: number): Promise<BreSearchInput<Promise<void>>> {
  // Keep the original reader's symbol-window size and promise cadence: the
  // caller charges each yielded read against the command's work budget.
  const block = Math.floor(16384 / 12);
  let length = byteLength;
  if (!unicode || asciiPrefix === byteLength) {
    const windowSize = unicode ? block : 16384;
    storage.retainMemory(Math.min(windowSize, byteLength));
    let first = -1;
    let bytes: Uint8Array = new Uint8Array(0);
    function* load(index: number) {
      if (index >= first && index < first + bytes.length) return;
      first = Math.floor(index / windowSize) * windowSize;
      yield storage.read(start + first, Math.min(windowSize, length - first)).then(loaded => { bytes = loaded; });
    }
    return { byteLength, length,
      *value(index) {
        if (index < 0 || index >= length) return undefined;
        yield* load(index);
        return bytes[index - first];
      },
      *boundary(index) {
        if (unicode && index !== length) yield* load(index);
        return index;
      }
    };
  }
  // Store sparse byte offsets; decode only two nearby windows so reverse
  // search can revisit a boundary without reloading it.
  const base = storage.allocate(0);
  storage.retainMemory(8192 + block * 12);
  length = 0;
  {
    const offsets = new DataView(new ArrayBuffer(8192));
    let used = 0;
    for (let offset = 0; offset < byteLength;) {
      const bytes = await storage.read(start + offset, Math.min(16384, byteLength - offset));
      // Keep up to three trailing bytes for the next complete scalar.
      const end = offset + bytes.length === byteLength ? bytes.length : bytes.length - 3;
      let consumed = 0;
      while (consumed < end) {
        // Prefix detection already charged its ASCII symbols and first high byte.
        const step = session.step(length <= asciiPrefix ? 0 : 1);
        if (step) await step;
        if (length % block === 0) {
          offsets.setFloat64(used, offset + consumed, true);
          used += 8;
          if (used === offsets.byteLength) {
            await storage.append(new Uint8Array(offsets.buffer));
            used = 0;
          }
        }
        consumed += breSearchSymbolWidth(bytes, consumed);
        length++;
      }
      offset += consumed;
    }
    if (used) await storage.append(new Uint8Array(offsets.buffer, 0, used));
  }
  function window() {
    return { first: -1, offset: 0, values: new Uint32Array(block), offsets: new Uint16Array(block) };
  }
  let current = window(), previous = window();
  async function load(first: number) {
    const offset = await storage.read(base + first / block * 8, 8);
    current.offset = new DataView(offset.buffer, offset.byteOffset, 8).getFloat64(0, true);
    // Four bytes per symbol guarantees the last scalar is complete, even
    // when it crosses a storage page or the previous decoding window.
    const bytes = await storage.read(start + current.offset, Math.min(4 * block, byteLength - current.offset));
    let pos = 0;
    for (let i = 0; i < block && first + i < length; i++) {
      const step = session.step(0);
      if (step) await step;
      const lead = bytes[pos]!, width = breSearchSymbolWidth(bytes, pos);
      let value = width === 1 ? lead < 0x80 ? lead : 0xdc00 + lead : lead & (1 << (7 - width)) - 1;
      for (let j = 1; j < width; j++) value = value * 64 + (bytes[pos+j]! & 63);
      current.values[i] = value;
      current.offsets[i] = pos;
      pos += width;
    }
    current.first = first;
  }
  function* select(index: number) {
    const first = index - index % block;
    if (current.first === first) return;
    const swap = previous;
    previous = current;
    current = swap;
    yield current.first === first ? Promise.resolve() : load(first);
  }
  return { byteLength, length,
    *value(index) {
      if (index < 0 || index >= length) return undefined;
      yield* select(index);
      return current.values[index - current.first];
    },
    *boundary(index) {
      if (index === length) return byteLength;
      yield* select(index);
      return current.offset + current.offsets[index - current.first]!;
    }
  };
}
