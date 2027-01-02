import { indicBlocks } from "./text-indic.js";
import { OpenTypeLayout } from "./opentype-layout.js";

export interface GlyphPosition {
  id: number; x: number; y: number; advanceX: number; advanceY: number;
  indic?: { code: number; spacing?: boolean; base?: boolean; half?: boolean; reph?: boolean; ligated?: boolean; postbase?: boolean };
  mark?: boolean;
  advance?: number;
  cursiveParent?: number;
  form?: number;
  joinControl?: number;
  ligatureComponents?: number;
  markLigature?: { glyph: GlyphPosition; component: number };
  attachment?: { parent: number; x: number; y: number };
}

/** Design-unit kerning and contextual positioning; device hints do not affect outlines. */
export class GlyphPositioning extends OpenTypeLayout {
  constructor(bytes: Uint8Array, definitions?: Uint8Array, private readonly scale = 1, private readonly coordinates: readonly number[] = []) {
    super(bytes, definitions);
  }

  private *variation(offset: number, step: () => boolean): Generator<void, number> {
    const v = this.definitions;
    if (this.view.getUint16(offset + 4) !== 0x8000 || !v || v.getUint32(0) < 0x10003) return 0;
    const store = v.getUint32(14);
    if (!store) return 0;
    if (v.getUint16(store) !== 1) throw new TypeError("unsupported font variation store");
    const outer = this.view.getUint16(offset), inner = this.view.getUint16(offset + 2), count = v.getUint16(store + 6);
    if (outer >= count || store + 8 + count * 4 > v.byteLength) throw new TypeError("invalid font variation index");
    const regions = store + v.getUint32(store + 2), data = store + v.getUint32(store + 8 + outer * 4);
    const axes = v.getUint16(regions), regionCount = v.getUint16(regions + 2);
    if (axes !== this.coordinates.length || regions + 4 + regionCount * axes * 6 > v.byteLength) throw new TypeError("invalid font variation regions");
    const items = v.getUint16(data), words = v.getUint16(data + 2), countRegions = v.getUint16(data + 4);
    const wide = words & 0x8000 ? 4 : 2, wordCount = words & 0x7fff, rowSize = wordCount * wide + (countRegions - wordCount) * wide / 2;
    if (inner >= items || wordCount > countRegions || data + 6 + countRegions * 2 + items * rowSize > v.byteLength) throw new TypeError("invalid font variation deltas");
    let cursor = data + 6 + countRegions * 2 + inner * rowSize, result = 0;
    for (let i = 0; i < countRegions; i++) {
      if (step()) yield;
      const index = v.getUint16(data + 6 + i * 2);
      if (index >= regionCount) throw new TypeError("invalid font variation region index");
      const size = i < wordCount ? wide : wide / 2;
      const delta = size === 4 ? v.getInt32(cursor) : size === 2 ? v.getInt16(cursor) : v.getInt8(cursor);
      cursor += size;
      let scalar = 1;
      for (let axis = 0; axis < axes; axis++) {
        if (step()) yield;
        const record = regions + 4 + (index * axes + axis) * 6;
        const start = v.getInt16(record) / 16384, peak = v.getInt16(record + 2) / 16384, end = v.getInt16(record + 4) / 16384;
        const value = this.coordinates[axis]!;
        if (!peak || start > peak || peak > end || start < 0 && end > 0 || value === peak) continue;
        if (value <= start || value >= end) { scalar = 0; break; }
        scalar *= value < peak ? (value - start) / (peak - start) : (end - value) / (end - peak);
      }
      result += scalar * delta;
    }
    return result;
  }

  private *anchor(offset: number, step: () => boolean): Generator<void, [number, number]> {
    const format = this.view.getUint16(offset);
    if (format < 1 || format > 3) throw new TypeError("unsupported GPOS anchor format");
    if (offset + 4 + format * 2 > this.view.byteLength) throw new TypeError("truncated GPOS anchor");
    const position: [number, number] = [this.view.getInt16(offset + 2), this.view.getInt16(offset + 4)];
    if (format === 3) for (let axis = 0; axis < 2; axis++) {
      const device = this.view.getUint16(offset + 6 + axis * 2);
      if (device) position[axis] = (Math.round(position[axis]! * this.scale) + Math.round((yield* this.variation(offset + device, step)) * this.scale)) / this.scale;
    }
    return position;
  }

  private *cursive(offset: number, glyphs: GlyphPosition[], current: number, flags: number, filter: number, rightToLeft: boolean, step: () => boolean): Generator<void, boolean> {
    const v = this.view;
    if (v.getUint16(offset) !== 1) throw new TypeError("unsupported GPOS cursive format");
    const coverage = offset + v.getUint16(offset + 2), count = v.getUint16(offset + 4);
    if (offset + 6 + count * 4 > v.byteLength) throw new TypeError("truncated GPOS cursive anchors");
    const first = this.coverage(v, coverage, glyphs[current]!.id);
    if (first < 0) return false;
    let next = current + 1;
    while (next < glyphs.length && (glyphs[next]!.joinControl !== undefined || this.ignored(glyphs[next]!.id, flags, filter))) { if (step()) yield; next++; }
    if (next === glyphs.length) return false;
    const second = this.coverage(v, coverage, glyphs[next]!.id);
    if (second < 0) return false;
    if (first >= count || second >= count) throw new TypeError("invalid GPOS cursive coverage");
    const a = v.getUint16(offset + 6 + first * 4 + 2);
    const b = v.getUint16(offset + 6 + second * 4);
    if (!a || !b) return false;
    const leftAnchor = yield* this.anchor(offset + a, step), rightAnchor = yield* this.anchor(offset + b, step);
    const left = glyphs[current]!, right = glyphs[next]!;
    if (left.advance === undefined || right.advance === undefined) throw new TypeError("cursive positioning requires glyph advances");
    if (rightToLeft) {
      const shift = Math.round((leftAnchor[0] + left.x) * this.scale) / this.scale;
      left.advanceX -= shift; left.x -= shift;
      right.advance = Math.round((rightAnchor[0] + right.x) * this.scale) / this.scale; right.advanceX = 0;
    } else {
      left.advance = Math.round((leftAnchor[0] + left.x) * this.scale) / this.scale; left.advanceX = 0;
      const shift = Math.round((rightAnchor[0] + right.x) * this.scale) / this.scale;
      right.advanceX -= shift; right.x -= shift;
    }
    const child = flags & 1 ? current : next, parent = flags & 1 ? next : current;
    // Reroot the child's existing chain before attaching it to a new baseline.
    // Relative offsets change sign when an edge changes direction.
    let index = child, previous: number | undefined, relative = 0;
    while (true) {
      if (step()) yield;
      const glyph = glyphs[index]!, ancestor = glyph.cursiveParent, y = glyph.y;
      if (previous === undefined) delete glyph.cursiveParent;
      else { glyph.cursiveParent = previous; glyph.y = -relative; }
      if (ancestor === undefined || ancestor === parent) break;
      previous = index; relative = y; index = ancestor;
    }
    const attached = glyphs[child]!;
    attached.cursiveParent = parent;
    attached.y = (flags & 1 ? -1 : 1) * Math.round((leftAnchor[1] - rightAnchor[1]) * this.scale) / this.scale;
    delete attached.attachment;
    if (glyphs[parent]!.cursiveParent === child) { delete glyphs[parent]!.cursiveParent; glyphs[parent]!.y = 0; }
    return true;
  }

  private *attach(type: number, offset: number, glyphs: GlyphPosition[], current: number, flags: number, filter: number, step: () => boolean): Generator<void, boolean> {
    const v = this.view;
    if (v.getUint16(offset) !== 1) throw new TypeError("unsupported GPOS mark format");
    const mark = this.coverage(v, offset + v.getUint16(offset + 2), glyphs[current]!.id);
    if (mark < 0) return false;
    let parent = current - 1;
    while (parent >= 0 && (glyphs[parent]!.indic && glyphs[parent]!.joinControl !== undefined || (type === 6 ? this.ignored(glyphs[parent]!.id, flags, filter) : this.isMark(glyphs[parent]!.id)))) { if (step()) yield; parent--; }
    if (parent < 0) return false;
    if (type === 6) {
      const first = glyphs[parent]!.markLigature, second = glyphs[current]!.markLigature;
      if (first?.glyph !== second?.glyph || first?.component !== second?.component) return false;
    }
    const base = this.coverage(v, offset + v.getUint16(offset + 4), glyphs[parent]!.id);
    if (base < 0) return false;
    const classes = v.getUint16(offset + 6), marks = offset + v.getUint16(offset + 8), bases = offset + v.getUint16(offset + 10);
    const markCount = v.getUint16(marks), baseCount = v.getUint16(bases);
    if (mark >= markCount || base >= baseCount || marks + 2 + markCount * 4 > v.byteLength || bases + 2 + baseCount * (type === 5 ? 1 : classes) * 2 > v.byteLength) throw new TypeError("truncated GPOS mark arrays");
    const record = marks + 2 + mark * 4, kind = v.getUint16(record);
    if (kind >= classes) throw new TypeError("invalid GPOS mark class");
    let anchorBase = bases, anchorRecord = bases + 2 + (base * classes + kind) * 2;
    if (type === 5) {
      anchorBase += v.getUint16(bases + 2 + base * 2);
      const components = v.getUint16(anchorBase), association = glyphs[current]!.markLigature;
      if (!components || anchorBase + 2 + components * classes * 2 > v.byteLength) throw new TypeError("invalid GPOS ligature components");
      const component = association && association.glyph === glyphs[parent] ? Math.min(association.component, components - 1) : components - 1;
      anchorRecord = anchorBase + 2 + (component * classes + kind) * 2;
    }
    const markAnchor = v.getUint16(record + 2), baseAnchor = v.getUint16(anchorRecord);
    if (!markAnchor || !baseAnchor) return false;
    const a = yield* this.anchor(marks + markAnchor, step), b = yield* this.anchor(anchorBase + baseAnchor, step);
    // Attachment replaces earlier placement; subsequent lookups may adjust it.
    glyphs[current]!.x = 0; glyphs[current]!.y = 0;
    // Round the anchor difference before accounting for glyph advances.
    // Combining both first can move a mark by a whole layout-grid unit.
    glyphs[current]!.attachment = { parent,
      x: Math.round((b[0] - a[0]) * this.scale) / this.scale,
      y: Math.round((b[1] - a[1]) * this.scale) / this.scale };
    delete glyphs[current]!.cursiveParent;
    return true;
  }

  private valueSize(format: number): number {
    if (format > 255) throw new TypeError("invalid GPOS value format");
    let size = 0;
    for (let bit = 1; bit <= 128; bit *= 2) if (format & bit) size += 2;
    return size;
  }

  private *value(offset: number, format: number, glyph: GlyphPosition, base: number, step: () => boolean, vertical: boolean): Generator<void, number> {
    const adjustments = [0, 0, 0, 0];
    for (let bit = 0; bit < 8; bit++) if (format & (1 << bit)) {
      if (bit < 4) adjustments[bit] = Math.round(this.view.getInt16(offset) * this.scale) / this.scale;
      else {
        const device = this.view.getUint16(offset);
        if (device) adjustments[bit - 4]! += Math.round((yield* this.variation(base + device, step)) * this.scale) / this.scale;
      }
      offset += 2;
    }
    glyph.x += adjustments[0]!;
    glyph.y += adjustments[1]!;
    if (vertical) glyph.advanceY -= adjustments[3]!;
    else glyph.advanceX += adjustments[2]!;
    return offset;
  }

  private *single(offset: number, glyph: GlyphPosition, step: () => boolean, vertical: boolean): Generator<void, boolean> {
    const v = this.view, format = v.getUint16(offset), coverage = this.coverage(v, offset + v.getUint16(offset + 2), glyph.id);
    if (coverage < 0) return false;
    const valueFormat = v.getUint16(offset + 4), size = this.valueSize(valueFormat);
    let value = offset + 6;
    if (format === 2) {
      const count = v.getUint16(value);
      if (coverage >= count || value + 2 + count * size > v.byteLength) throw new TypeError("invalid GPOS single value count");
      value += 2 + coverage * size;
    } else if (format !== 1) throw new TypeError("unsupported GPOS single format");
    yield* this.value(value, valueFormat, glyph, offset, step, vertical);
    return true;
  }

  private *pair(offset: number, left: GlyphPosition, right: GlyphPosition, step: () => boolean, vertical: boolean): Generator<void, number> {
    const v = this.view, format = v.getUint16(offset), coverage = this.coverage(v, offset + v.getUint16(offset + 2), left.id);
    if (coverage < 0) return 0;
    const firstFormat = v.getUint16(offset + 4), secondFormat = v.getUint16(offset + 6);
    const firstSize = this.valueSize(firstFormat), secondSize = this.valueSize(secondFormat), recordSize = firstSize + secondSize;
    let value: number, base = offset;
    if (format === 1) {
      const count = v.getUint16(offset + 8);
      if (coverage >= count || offset + 10 + count * 2 > v.byteLength) throw new TypeError("invalid GPOS pair set count");
      const set = offset + v.getUint16(offset + 10 + coverage * 2), pairs = v.getUint16(set), width = 2 + recordSize;
      base = set;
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
    const second = yield* this.value(value, firstFormat, left, base, step, vertical);
    yield* this.value(second, secondFormat, right, base, step, vertical);
    return secondFormat ? 2 : 1;
  }

  private *match(glyphs: GlyphPosition[], current: number, direction: -1 | 1, count: number, pattern: number, format: number, base: number, classes: number, flags: number, filter: number, step: () => boolean, matched?: (index: number) => void): Generator<void, number> {
    const v = this.view;
    if (pattern + count * 2 > v.byteLength) throw new TypeError("truncated GPOS context");
    for (let i = 0; i < count; i++) {
      const expected = v.getUint16(pattern + i * 2);
      for (;;) {
        if (step()) yield; current += direction;
        const glyph = glyphs[current];
        if (!glyph) return -1;
        const matches = format === 3 ? this.coverage(v, base + expected, glyph.id) >= 0 : (format === 2 ? this.glyphClass(v, classes, glyph.id) : glyph.id) === expected;
        if (this.ignored(glyph.id, flags, filter) || glyph.indic && glyph.joinControl !== undefined && !matches) continue;
        if (!matches) return -1;
        matched?.(current); break;
      }
    }
    return current;
  }

  private *context(type: number, offset: number, glyphs: GlyphPosition[], current: number, flags: number, filter: number, depth: number, step: () => boolean, allocate: (count: number) => void, rightToLeft: boolean, vertical: boolean): Generator<void, number | null> {
    const v = this.view, format = v.getUint16(offset), chained = type === 8;
    if (format < 1 || format > 3) throw new TypeError("unsupported GPOS context format");
    let set = offset, rules = 1, backClasses = 0, inputClasses = 0, lookClasses = 0;
    if (format !== 3) {
      const coverage = this.coverage(v, offset + v.getUint16(offset + 2), glyphs[current]!.id);
      if (coverage < 0) return null;
      let cursor = offset + 4;
      if (format === 2) {
        if (chained) { backClasses = offset + v.getUint16(cursor); cursor += 2; }
        inputClasses = offset + v.getUint16(cursor); cursor += 2;
        if (chained) { lookClasses = offset + v.getUint16(cursor); cursor += 2; }
      }
      const count = v.getUint16(cursor), index = format === 1 ? coverage : this.glyphClass(v, inputClasses, glyphs[current]!.id);
      if (cursor + 2 + count * 2 > v.byteLength) throw new TypeError("truncated GPOS context sets");
      if (index >= count) return null;
      const relative = v.getUint16(cursor + 2 + index * 2);
      if (!relative) return null;
      set = offset + relative; rules = v.getUint16(set);
      if (set + 2 + rules * 2 > v.byteLength) throw new TypeError("truncated GPOS context rules");
    }
    for (let rule = 0; rule < rules; rule++) {
      if (step()) yield;
      let cursor = format === 3 ? offset + 2 : set + v.getUint16(set + 2 + rule * 2);
      if (chained) {
        const count = v.getUint16(cursor); cursor += 2;
        if ((yield* this.match(glyphs, current, -1, count, cursor, format, offset, backClasses, flags, filter, step)) < 0) continue;
        cursor += count * 2;
      }
      const inputCount = v.getUint16(cursor); cursor += 2;
      if (!inputCount) throw new TypeError("empty GPOS input context");
      let recordCount = 0;
      if (!chained) { recordCount = v.getUint16(cursor); cursor += 2; }
      if (format === 3) {
        if (this.coverage(v, offset + v.getUint16(cursor), glyphs[current]!.id) < 0) continue;
        cursor += 2;
      }
      allocate(inputCount);
      const targets = [current];
      const last = yield* this.match(glyphs, current, 1, inputCount - 1, cursor, format, offset, inputClasses, flags, filter, step, index => targets.push(index));
      if (last < 0) continue;
      cursor += (inputCount - 1) * 2;
      if (chained) {
        const count = v.getUint16(cursor); cursor += 2;
        if ((yield* this.match(glyphs, last, 1, count, cursor, format, offset, lookClasses, flags, filter, step)) < 0) continue;
        cursor += count * 2;
        recordCount = v.getUint16(cursor); cursor += 2;
      }
      if (cursor + recordCount * 4 > v.byteLength) throw new TypeError("truncated GPOS sequence lookups");
      for (let i = 0; i < recordCount; i++) {
        if (step()) yield;
        const sequence = v.getUint16(cursor + i * 4), lookup = v.getUint16(cursor + i * 4 + 2), target = targets[sequence];
        if (target === undefined) throw new TypeError("invalid GPOS sequence index");
        yield* this.lookup(lookup, glyphs, target, depth + 1, step, allocate, rightToLeft, vertical);
      }
      return last + 1;
    }
    return null;
  }

  private *lookup(index: number, glyphs: GlyphPosition[], current: number, depth: number, step: () => boolean, allocate: (count: number) => void, rightToLeft: boolean, vertical: boolean): Generator<void, number | null> {
    if (depth > 32) throw new RangeError("GPOS lookup depth limit exceeded");
    if (step()) yield;
    const v = this.view, lookups = v.getUint16(8), lookupCount = v.getUint16(lookups);
    if (index >= lookupCount) throw new TypeError("invalid GPOS lookup index");
    const lookup = lookups + v.getUint16(lookups + 2 + index * 2), kind = v.getUint16(lookup), flags = v.getUint16(lookup + 2), count = v.getUint16(lookup + 4);
    if (flags & 0xe0) throw new TypeError("invalid GPOS lookup flags");
    const filter = flags & 16 ? v.getUint16(lookup + 6 + count * 2) : 0;
    if (glyphs[current]!.indic && glyphs[current]!.joinControl !== undefined || this.ignored(glyphs[current]!.id, flags, filter)) return null;
    for (let i = 0; i < count; i++) {
      if (step()) yield;
      let offset = lookup + v.getUint16(lookup + 6 + i * 2), type = kind;
      if (type === 9) {
        if (v.getUint16(offset) !== 1 || v.getUint16(offset + 2) === 9) throw new TypeError("unsupported GPOS extension lookup");
        type = v.getUint16(offset + 2); offset += v.getUint32(offset + 4);
      }
      if (type === 1) {
        if (yield* this.single(offset, glyphs[current]!, step, vertical)) return current + 1;
      } else if (type === 2) {
        let right = current + 1;
        while (right < glyphs.length && (glyphs[right]!.indic && glyphs[right]!.joinControl !== undefined || this.ignored(glyphs[right]!.id, flags, filter))) { if (step()) yield; right++; }
        if (right === glyphs.length) return null;
        const consumed = yield* this.pair(offset, glyphs[current]!, glyphs[right]!, step, vertical);
        if (consumed) return consumed === 2 ? right + 1 : current + 1;
      } else if (type === 3) {
        if (yield* this.cursive(offset, glyphs, current, flags, filter, rightToLeft, step)) return current + 1;
      } else if (type === 4 || type === 5 || type === 6) {
        if (yield* this.attach(type, offset, glyphs, current, flags, filter, step)) return current + 1;
      } else if (type === 7 || type === 8) {
        const next = yield* this.context(type, offset, glyphs, current, flags, filter, depth, step, allocate, rightToLeft, vertical);
        if (next !== null) return next;
      } else throw new TypeError("unsupported GPOS kerning lookup");
    }
    return null;
  }

  *apply(glyphs: GlyphPosition[], step: () => boolean, allocate: (count: number) => void, script = 0x6c61746e, language = 0, vertical = false): Generator<void, boolean> {
    // Native vertical text enables mark attachment but neither kern nor vkrn.
    const kerning = vertical ? undefined : yield* this.lookups([0x6b65726e], step, allocate, script, language);
    const marks = yield* this.lookups(script in indicBlocks ? [0x6d61726b, 0x6d6b6d6b, ...vertical ? [] : [0x64697374], 0x6162766d, 0x626c776d] : [0x6d61726b, 0x6d6b6d6b], step, allocate, script, language); // mark, mkmk; Indic also dist, abvm, blwm
    const cursive = vertical ? undefined : yield* this.lookups([0x63757273], step, allocate, script, language); // curs
    if (!kerning && !marks && !cursive) return false;
    const selected = new Set([...kerning ?? [], ...marks ?? [], ...cursive ?? []]);
    for (const index of [...selected].sort((a, b) => a - b)) {
      if (step()) yield;
      for (let i = 0; i < glyphs.length;) i = (yield* this.lookup(index, glyphs, i, 0, step, allocate, script === 0x61726162, vertical)) ?? i + 1;
    }
    return !!kerning;
  }
}
