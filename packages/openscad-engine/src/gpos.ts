import { OpenTypeLayout } from "./opentype-layout.js";

export interface GlyphPosition { id: number; x: number; y: number; advanceX: number; advanceY: number; mark?: boolean }

/** Design-unit pair positioning. Device hints do not affect unhinted outlines. */
export class PairPositioning extends OpenTypeLayout {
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

  *apply(glyphs: GlyphPosition[], step: () => boolean, allocate: (count: number) => void): Generator<void, boolean> {
    const selected = yield* this.lookups([0x6b65726e], step, allocate); // kern
    if (!selected) return false;
    const v = this.view, lookups = v.getUint16(8);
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
    return true;
  }
}
