import { OpenTypeLayout } from "./opentype-layout.js";
import type { GlyphPosition } from "./gpos.js";

/** Substitute glyphs before their advances and positioning are evaluated. */
export class GlyphSubstitution extends OpenTypeLayout {
  private *substitute(type: number, offset: number, glyphs: GlyphPosition[], index: number, omitted: Set<number>, flags: number, filter: number, step: () => boolean, allocate: (count: number) => void): Generator<void, GlyphPosition[] | undefined> {
    const v = this.view;
    if (type === 7) {
      if (v.getUint16(offset) !== 1 || v.getUint16(offset + 2) === 7) throw new TypeError("invalid GSUB extension lookup");
      type = v.getUint16(offset + 2); offset += v.getUint32(offset + 4);
    }
    const format = v.getUint16(offset), current = glyphs[index]!;
    const coverage = this.coverage(v, offset + v.getUint16(offset + 2), current.id);
    if (coverage < 0) return undefined;
    if (type === 8) {
      if (format !== 1) throw new TypeError("unsupported GSUB reverse chaining format");
      let cursor = offset + 4;
      for (const direction of [-1, 1]) {
        const count = v.getUint16(cursor); cursor += 2;
        if (cursor + count * 2 > v.byteLength) throw new TypeError("truncated GSUB reverse context");
        let position = index;
        for (let i = 0; i < count; i++) {
          if (step()) yield;
          do { if (step()) yield; position += direction; }
          while (position >= 0 && position < glyphs.length && (omitted.has(position) || this.ignored(glyphs[position]!.id, flags, filter)));
          if (position < 0 || position >= glyphs.length || this.coverage(v, offset + v.getUint16(cursor + i * 2), glyphs[position]!.id) < 0) return undefined;
        }
        cursor += count * 2;
      }
      const count = v.getUint16(cursor);
      if (coverage >= count || cursor + 2 + count * 2 > v.byteLength) throw new TypeError("invalid GSUB reverse replacement");
      current.id = v.getUint16(cursor + 2 + coverage * 2);
      return [current];
    }
    if (type === 1) {
      if (format === 1) current.id = (current.id + v.getInt16(offset + 4)) & 0xffff;
      else if (format === 2) {
        const count = v.getUint16(offset + 4);
        if (coverage >= count || offset + 6 + count * 2 > v.byteLength) throw new TypeError("invalid GSUB single substitution");
        current.id = v.getUint16(offset + 6 + coverage * 2);
      } else throw new TypeError("unsupported GSUB single substitution format");
      return [current];
    }
    if (type === 2 || type === 3) {
      const count = v.getUint16(offset + 4);
      if (format !== 1 || coverage >= count || offset + 6 + count * 2 > v.byteLength) throw new TypeError("invalid GSUB sequence set");
      const sequence = offset + v.getUint16(offset + 6 + coverage * 2), length = v.getUint16(sequence);
      if (sequence + 2 + length * 2 > v.byteLength) throw new TypeError("truncated GSUB glyph sequence");
      if (type === 3) {
        if (!length) throw new TypeError("empty GSUB alternate set");
        current.id = v.getUint16(sequence + 2); return [current];
      }
      allocate(length * 5);
      const replacements: GlyphPosition[] = [];
      for (let i = 0; i < length; i++) { if (step()) yield; replacements.push({ ...current, id: v.getUint16(sequence + 2 + i * 2) }); }
      return replacements;
    }
    if (type !== 4 || format !== 1) throw new TypeError("unsupported GSUB substitution lookup");
    const count = v.getUint16(offset + 4);
    if (coverage >= count || offset + 6 + count * 2 > v.byteLength) throw new TypeError("invalid GSUB ligature set");
    const set = offset + v.getUint16(offset + 6 + coverage * 2), ligatures = v.getUint16(set);
    if (set + 2 + ligatures * 2 > v.byteLength) throw new TypeError("truncated GSUB ligature set");
    for (let i = 0; i < ligatures; i++) {
      if (step()) yield;
      const ligature = set + v.getUint16(set + 2 + i * 2), components = v.getUint16(ligature + 2);
      if (!components || ligature + 4 + (components - 1) * 2 > v.byteLength) throw new TypeError("invalid GSUB ligature components");
      const matched: number[] = []; let cursor = index + 1;
      for (let component = 1; component < components; component++) {
        if (step()) yield;
        while (cursor < glyphs.length && (omitted.has(cursor) || this.ignored(glyphs[cursor]!.id, flags, filter))) { if (step()) yield; cursor++; }
        if (cursor === glyphs.length || glyphs[cursor]!.id !== v.getUint16(ligature + 2 + component * 2)) break;
        allocate(1); matched.push(cursor++);
      }
      if (matched.length !== components - 1) continue;
      current.id = v.getUint16(ligature);
      for (const position of matched) { if (step()) yield; allocate(1); omitted.add(position); }
      return [current];
    }
    return undefined;
  }

  *apply(glyphs: GlyphPosition[], vertical: boolean, step: () => boolean, allocate: (count: number) => void): Generator<void> {
    // Common composition and localization apply in both writing orientations.
    const tags = [0x63636d70, 0x6c6f636c, 0x726c6967]; // ccmp, locl, rlig
    if (vertical) tags.push(0x76657274, 0x76727432); // vert, vrt2
    else tags.push(0x6c696761, 0x636c6967); // liga, clig
    const selected = yield* this.lookups(tags, step, allocate);
    if (!selected) return;
    const v = this.view, list = v.getUint16(8), lookupCount = v.getUint16(list);
    for (const index of [...selected].sort((a, b) => a - b)) {
      if (step()) yield;
      if (index >= lookupCount) throw new TypeError("invalid GSUB lookup index");
      const lookup = list + v.getUint16(list + 2 + index * 2), type = v.getUint16(lookup), flags = v.getUint16(lookup + 2), count = v.getUint16(lookup + 4);
      if (flags & 0xe0) throw new TypeError("invalid GSUB lookup flags");
      const filter = flags & 16 ? v.getUint16(lookup + 6 + count * 2) : 0;
      const reverse = type === 8 || type === 7 && count > 0 && v.getUint16(lookup + v.getUint16(lookup + 6) + 2) === 8;
      // Each lookup produces a new sequence in one pass. Splicing after each
      // match would repeatedly move the remaining text and make long runs quadratic.
      const output: GlyphPosition[] = [], omitted = new Set<number>();
      for (let i = reverse ? glyphs.length - 1 : 0; i >= 0 && i < glyphs.length; i += reverse ? -1 : 1) {
        if (step()) yield;
        if (omitted.has(i)) continue;
        let replacement: GlyphPosition[] | undefined;
        for (let j = 0; !this.ignored(glyphs[i]!.id, flags, filter) && j < count; j++) {
          if (step()) yield;
          replacement = yield* this.substitute(type, lookup + v.getUint16(lookup + 6 + j * 2), glyphs, i, omitted, flags, filter, step, allocate);
          if (replacement !== undefined) break;
        }
        for (const glyph of replacement ?? [glyphs[i]!]) { if (step()) yield; allocate(1); output.push(glyph); }
      }
      glyphs.length = 0;
      for (let i = reverse ? output.length - 1 : 0; i >= 0 && i < output.length; i += reverse ? -1 : 1) {
        if (step()) yield; glyphs.push(output[i]!);
      }
    }
  }
}
