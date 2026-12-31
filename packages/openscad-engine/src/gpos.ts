export interface GlyphPosition { id: number; x: number; y: number; advanceX: number; advanceY: number }

/** Design-unit pair positioning. Device hints do not affect unhinted outlines. */
export class PairPositioning {
  private readonly view: DataView;
  private readonly definitions?: DataView;
  constructor(bytes: Uint8Array, definitions?: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (this.view.getUint16(0) !== 1) throw new TypeError("unsupported GPOS version");
    if (definitions) this.definitions = new DataView(definitions.buffer, definitions.byteOffset, definitions.byteLength);
  }

  private coverage(v: DataView, offset: number, glyph: number): number {
    const format = v.getUint16(offset), count = v.getUint16(offset + 2);
    const width = format === 1 ? 2 : format === 2 ? 6 : 0;
    if (!width || offset + 4 + count * width > v.byteLength) throw new TypeError("invalid GPOS coverage");
    let lower = 0, upper = count;
    while (lower < upper) {
      const mid = (lower + upper) >>> 1, record = offset + 4 + mid * width;
      const first = v.getUint16(record), last = format === 1 ? first : v.getUint16(record + 2);
      if (glyph < first) upper = mid;
      else if (glyph > last) lower = mid + 1;
      else return format === 1 ? mid : v.getUint16(record + 4) + glyph - first;
    }
    return -1;
  }

  private glyphClass(v: DataView, offset: number, glyph: number): number {
    if (!offset) return 0;
    const format = v.getUint16(offset);
    if (format === 1) {
      const first = v.getUint16(offset + 2), count = v.getUint16(offset + 4);
      if (offset + 6 + count * 2 > v.byteLength) throw new TypeError("truncated GPOS classes");
      return glyph < first || glyph >= first + count ? 0 : v.getUint16(offset + 6 + (glyph - first) * 2);
    }
    if (format !== 2) throw new TypeError("unsupported GPOS class format");
    const count = v.getUint16(offset + 2);
    if (offset + 4 + count * 6 > v.byteLength) throw new TypeError("truncated GPOS class ranges");
    let lower = 0, upper = count;
    while (lower < upper) {
      const mid = (lower + upper) >>> 1, record = offset + 4 + mid * 6;
      if (glyph < v.getUint16(record)) upper = mid;
      else if (glyph > v.getUint16(record + 2)) lower = mid + 1;
      else return v.getUint16(record + 4);
    }
    return 0;
  }

  private pair(offset: number, left: GlyphPosition, right: GlyphPosition): number {
    const v = this.view, format = v.getUint16(offset), coverage = this.coverage(v, offset + v.getUint16(offset + 2), left.id);
    if (coverage < 0) return 0;
    const firstFormat = v.getUint16(offset + 4), secondFormat = v.getUint16(offset + 6);
    if ((firstFormat | secondFormat) > 255) throw new TypeError("invalid GPOS value format");
    const size = (format: number): number => { let count = 0; for (let bit = 1; bit <= 128; bit *= 2) if (format & bit) count += 2; return count; };
    const firstSize = size(firstFormat), secondSize = size(secondFormat), recordSize = firstSize + secondSize;
    let value: number;
    if (format === 1) {
      const count = v.getUint16(offset + 8);
      if (coverage >= count || offset + 10 + count * 2 > v.byteLength) throw new TypeError("invalid GPOS pair set count");
      const set = offset + v.getUint16(offset + 10 + coverage * 2), pairs = v.getUint16(set), width = 2 + recordSize;
      if (set + 2 + pairs * width > v.byteLength) throw new TypeError("truncated GPOS pair set");
      let lower = 0, upper = pairs, found = -1;
      while (lower < upper) {
        const mid = (lower + upper) >>> 1, record = set + 2 + mid * width, glyph = v.getUint16(record);
        if (right.id < glyph) upper = mid;
        else if (right.id > glyph) lower = mid + 1;
        else { found = record + 2; break; }
      }
      if (found < 0) return 0;
      value = found;
    } else if (format === 2) {
      const first = this.glyphClass(v, offset + v.getUint16(offset + 8), left.id), second = this.glyphClass(v, offset + v.getUint16(offset + 10), right.id);
      const rows = v.getUint16(offset + 12), columns = v.getUint16(offset + 14);
      if (first >= rows || second >= columns || offset + 16 + rows * columns * recordSize > v.byteLength) throw new TypeError("invalid GPOS class matrix");
      value = offset + 16 + (first * columns + second) * recordSize;
    } else throw new TypeError("unsupported GPOS pair format");
    for (const [glyph, format] of [[left, firstFormat], [right, secondFormat]] as const) {
      for (let bit = 0; bit < 8; bit++) if (format & (1 << bit)) {
        const adjustment = v.getInt16(value); value += 2;
        if (bit === 0) glyph.x += adjustment;
        else if (bit === 1) glyph.y += adjustment;
        else if (bit === 2) glyph.advanceX += adjustment;
        else if (bit === 3) glyph.advanceY += adjustment;
      }
    }
    return secondFormat ? 2 : 1;
  }

  private ignored(glyph: number, flags: number, filter: number): boolean {
    const v = this.definitions;
    if (!v) return false;
    const kind = this.glyphClass(v, v.getUint16(4), glyph);
    if (kind === 1 && flags & 2 || kind === 2 && flags & 4 || kind === 3 && flags & 8) return true;
    if (kind !== 3) return false;
    if (flags & 16) {
      if (v.getUint16(2) < 2) throw new TypeError("GPOS filtering requires GDEF mark sets");
      const sets = v.getUint16(12);
      if (!sets || v.getUint16(sets) !== 1 || filter >= v.getUint16(sets + 2)) throw new TypeError("invalid GDEF mark set");
      return this.coverage(v, sets + v.getUint32(sets + 4 + filter * 4), glyph) < 0;
    }
    return !!(flags >>> 8) && this.glyphClass(v, v.getUint16(10), glyph) !== flags >>> 8;
  }

  *apply(glyphs: GlyphPosition[], step: () => boolean, allocate: (count: number) => void): Generator<void, boolean> {
    const v = this.view, scripts = v.getUint16(4), features = v.getUint16(6), lookups = v.getUint16(8);
    const scriptCount = v.getUint16(scripts); let script = 0, fallback = 0;
    for (let i = 0; i < scriptCount; i++) {
      if (step()) yield;
      const record = scripts + 2 + i * 6, tag = v.getUint32(record);
      if (tag === 0x6c61746e) script = scripts + v.getUint16(record + 4); // latn
      if (tag === 0x44464c54) fallback = scripts + v.getUint16(record + 4); // DFLT
    }
    script ||= fallback;
    if (!script || !v.getUint16(script)) return false;
    const language = script + v.getUint16(script), featureCount = v.getUint16(language + 4), totalFeatures = v.getUint16(features);
    const selected = new Set<number>(); let available = false;
    for (let i = -1; i < featureCount; i++) {
      if (step()) yield;
      const index = v.getUint16(language + (i < 0 ? 2 : 6 + i * 2));
      if (i < 0 && index === 0xffff) continue;
      if (index >= totalFeatures) throw new TypeError("invalid GPOS feature index");
      const record = features + 2 + index * 6;
      if (v.getUint32(record) !== 0x6b65726e) continue; // kern
      available = true;
      const feature = features + v.getUint16(record + 4), count = v.getUint16(feature + 2);
      for (let j = 0; j < count; j++) {
        if (step()) yield;
        const index = v.getUint16(feature + 4 + j * 2);
        if (!selected.has(index)) { allocate(1); selected.add(index); }
      }
    }
    const lookupCount = v.getUint16(lookups);
    for (const index of [...selected].sort((a, b) => a - b)) {
      if (step()) yield;
      if (index >= lookupCount) throw new TypeError("invalid GPOS lookup index");
      const lookup = lookups + v.getUint16(lookups + 2 + index * 2), type = v.getUint16(lookup), flags = v.getUint16(lookup + 2), count = v.getUint16(lookup + 4);
      if (flags & 0xe0) throw new TypeError("invalid GPOS lookup flags");
      const filter = flags & 16 ? v.getUint16(lookup + 6 + count * 2) : 0;
      if (type !== 2 && type !== 9) throw new TypeError("unsupported GPOS kerning lookup");
      for (let i = 0; i + 1 < glyphs.length;) {
        if (step()) yield;
        if (this.ignored(glyphs[i]!.id, flags, filter)) { i++; continue; }
        let right = i + 1;
        while (right < glyphs.length && this.ignored(glyphs[right]!.id, flags, filter)) { if (step()) yield; right++; }
        if (right === glyphs.length) break;
        let consumed = 0;
        for (let j = 0; j < count; j++) {
          if (step()) yield;
          let offset = lookup + v.getUint16(lookup + 6 + j * 2);
          if (type === 9) {
            if (v.getUint16(offset) !== 1 || v.getUint16(offset + 2) !== 2) throw new TypeError("unsupported GPOS extension lookup");
            offset += v.getUint32(offset + 4);
          }
          consumed = this.pair(offset, glyphs[i]!, glyphs[right]!);
          if (consumed) break;
        }
        i = consumed === 2 ? right + 1 : i + 1;
      }
    }
    return available;
  }
}
