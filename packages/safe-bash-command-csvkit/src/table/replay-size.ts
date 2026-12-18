import type { RowStorage } from "./external.js";

/** Measure internal JSON rows without constructing their serialization. */
export async function replaySize(value: unknown, storage: RowStorage, step = storage.step): Promise<number> {
  step();
  if (typeof value === "string") {
    let size = value.length + 2;
    for (let start = 0; start < value.length; start += 4096) {
      const end = Math.min(value.length, start + 4096);
      step(end - start);
      await storage.checkpoint();
      for (let index = start; index < end; index++) {
        const code = value.charCodeAt(index);
        if (code === 34 || code === 92 || code >= 8 && code <= 10 || code === 12 || code === 13) size++;
        else if (code < 32) size += 5;
        else if (code >= 0xd800 && code <= 0xdbff) {
          const next = value.charCodeAt(index + 1);
          if (!(next >= 0xdc00 && next <= 0xdfff)) size += 5;
        } else if (code >= 0xdc00 && code <= 0xdfff) {
          const previous = value.charCodeAt(index - 1);
          if (!(previous >= 0xd800 && previous <= 0xdbff)) size += 5;
        }
      }
    }
    return size;
  }
  if (typeof value === "number") {
    // A binary64 JSON token has at most 24 UTF-16 units.
    storage.retain(48);
    step(24);
    return Number.isFinite(value) ? String(value).length : 4;
  }
  if (typeof value === "bigint") {
    // Grow a decimal bound before converting; neither sizing nor the replacer
    // may allocate an arbitrarily large decimal string without admission.
    let digits = 1, positive = 10n, negative = -10n;
    while (value >= positive || value <= negative) {
      storage.retain(64 + digits * 4);
      await storage.work(digits);
      positive *= positive;
      negative = -positive;
      digits *= 2;
    }
    storage.retain(64 + (digits + 1) * 4);
    await storage.work(digits);
    // {"csvkitBigint":"..."}; reserve both conversions and replacer storage.
    return 19 + value.toString().length;
  }
  if (value === null || value === undefined) return 4;
  if (typeof value === "boolean") return value ? 4 : 5;
  if (Array.isArray(value)) {
    let size = 2;
    for (let index = 0; index < value.length; index++) {
      size += (index ? 1 : 0) + await replaySize(value[index], storage, step);
      if (index % 4096 === 0) await storage.checkpoint();
    }
    return size;
  }
  if (typeof value === "object") {
    let size = 2, count = 0;
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      const child = (value as Record<string, unknown>)[key];
      if (child === undefined) continue;
      size += (count++ ? 1 : 0) + await replaySize(key, storage, step) + 1 + await replaySize(child, storage, step);
      if (count % 4096 === 0) await storage.checkpoint();
    }
    return size;
  }
  throw new TypeError("Unsupported replay value");
}
