import { OpenTypeLayout } from "./opentype-layout.js";
import type { GlyphPosition } from "./gpos.js";

interface GlyphNode {
  glyph?: GlyphPosition;
  previous?: GlyphNode | undefined;
  next?: GlyphNode | undefined;
  removed?: boolean;
}

/** Substitute glyphs before their advances and positioning are evaluated. */
export class GlyphSubstitution extends OpenTypeLayout {
  private *match(current: GlyphNode, direction: -1 | 1, count: number, pattern: number, format: number, base: number, classes: number, flags: number, filter: number, step: () => boolean, skipJoiners = false, onIgnored?: (node: GlyphNode) => void): Generator<void, GlyphNode | null> {
    const v = this.view;
    if (pattern + count * 2 > v.byteLength) throw new TypeError("truncated GSUB context");
    for (let i = 0; i < count; i++) {
      let candidate: GlyphNode | undefined = current;
      const expected = v.getUint16(pattern + i * 2);
      for (;;) {
        if (step()) yield;
        candidate = direction === 1 ? candidate.next : candidate.previous;
        if (!candidate?.glyph) return null;
        const id = candidate.glyph.id;
        const matches = format === 3 ? this.coverage(v, base + expected, id) >= 0 : (format === 2 ? this.glyphClass(v, classes, id) : id) === expected;
        // A joiner may be explicitly named by the font's contextual rule.
        if (this.ignored(id, flags, filter) || skipJoiners && candidate.glyph.joinControl === 0x200d && !matches) {
          onIgnored?.(candidate); continue;
        }
        if (!matches) return null;
        current = candidate; break;
      }
    }
    return current;
  }

  private *context(type: number, offset: number, current: GlyphNode, flags: number, filter: number, depth: number, step: () => boolean, allocate: (count: number) => void): Generator<void, GlyphNode | null | undefined> {
    const v = this.view, format = v.getUint16(offset), chained = type === 6;
    if (format < 1 || format > 3) throw new TypeError("unsupported GSUB context format");
    let set = offset, rules = 1, backClasses = 0, inputClasses = 0, lookClasses = 0;
    if (format !== 3) {
      const coverage = this.coverage(v, offset + v.getUint16(offset + 2), current.glyph!.id);
      if (coverage < 0) return null;
      let cursor = offset + 4;
      if (format === 2) {
        if (chained) { backClasses = offset + v.getUint16(cursor); cursor += 2; }
        inputClasses = offset + v.getUint16(cursor); cursor += 2;
        if (chained) { lookClasses = offset + v.getUint16(cursor); cursor += 2; }
      }
      const count = v.getUint16(cursor), index = format === 1 ? coverage : this.glyphClass(v, inputClasses, current.glyph!.id);
      if (cursor + 2 + count * 2 > v.byteLength) throw new TypeError("truncated GSUB context sets");
      if (index >= count) return null;
      const relative = v.getUint16(cursor + 2 + index * 2);
      if (!relative) return null;
      set = offset + relative; rules = v.getUint16(set);
      if (set + 2 + rules * 2 > v.byteLength) throw new TypeError("truncated GSUB context rules");
    }
    for (let rule = 0; rule < rules; rule++) {
      if (step()) yield;
      let cursor = format === 3 ? offset + 2 : set + v.getUint16(set + 2 + rule * 2);
      if (chained) {
        const count = v.getUint16(cursor); cursor += 2;
        if (!(yield* this.match(current, -1, count, cursor, format, offset, backClasses, flags, filter, step, true))) continue;
        cursor += count * 2;
      }
      const inputCount = v.getUint16(cursor); cursor += 2;
      if (!inputCount) throw new TypeError("empty GSUB input context");
      let recordCount = 0;
      if (!chained) { recordCount = v.getUint16(cursor); cursor += 2; }
      if (format === 3) {
        if (this.coverage(v, offset + v.getUint16(cursor), current.glyph!.id) < 0) continue;
        cursor += 2;
      }
      let ignored: Set<GlyphNode> | undefined;
      const last = yield* this.match(current, 1, inputCount - 1, cursor, format, offset, inputClasses, flags, filter, step, false, node => {
        allocate(1); (ignored ??= new Set()).add(node);
      });
      if (!last) continue;
      cursor += (inputCount - 1) * 2;
      if (chained) {
        const count = v.getUint16(cursor); cursor += 2;
        if (!(yield* this.match(last, 1, count, cursor, format, offset, lookClasses, flags, filter, step, true))) continue;
        cursor += count * 2;
        recordCount = v.getUint16(cursor); cursor += 2;
      }
      if (cursor + recordCount * 4 > v.byteLength) throw new TypeError("truncated GSUB sequence lookups");
      // These boundaries survive insertions and deletions. A removed end node
      // retains its successor so nested ligatures can consume the boundary too.
      const before = current.previous!; let end = last.next;
      // Sequence indices retain the original match's mark filtering. A glyph
      // that becomes a mark (or a newly inserted mark) still occupies a position.
      for (let i = 0; i < recordCount; i++) {
        if (step()) yield;
        while (end?.removed) { if (step()) yield; end = end.next; }
        const sequenceIndex = v.getUint16(cursor + i * 4), lookupIndex = v.getUint16(cursor + i * 4 + 2);
        let target = before.next, position = 0;
        while (target && target !== end) {
          if (step()) yield;
          if (!ignored?.has(target) && position++ === sequenceIndex) break;
          target = target.next;
        }
        if (target && target !== end) yield* this.lookup(lookupIndex, target, depth + 1, step, allocate);
      }
      while (end?.removed) { if (step()) yield; end = end.next; }
      return end;
    }
    return null;
  }

  private *substitute(type: number, offset: number, node: GlyphNode, flags: number, filter: number, depth: number, step: () => boolean, allocate: (count: number) => void): Generator<void, GlyphNode | null | undefined> {
    const v = this.view;
    if (type === 7) {
      if (v.getUint16(offset) !== 1 || v.getUint16(offset + 2) === 7) throw new TypeError("invalid GSUB extension lookup");
      type = v.getUint16(offset + 2); offset += v.getUint32(offset + 4);
    }
    if (type === 5 || type === 6) return yield* this.context(type, offset, node, flags, filter, depth, step, allocate);
    const format = v.getUint16(offset), current = node.glyph!;
    const coverage = this.coverage(v, offset + v.getUint16(offset + 2), current.id);
    if (coverage < 0) return null;
    if (type === 8) {
      if (format !== 1) throw new TypeError("unsupported GSUB reverse chaining format");
      let cursor = offset + 4;
      for (const direction of [-1, 1] as const) {
        const count = v.getUint16(cursor); cursor += 2;
        if (!(yield* this.match(node, direction, count, cursor, 3, offset, 0, flags, filter, step))) return null;
        cursor += count * 2;
      }
      const count = v.getUint16(cursor);
      if (coverage >= count || cursor + 2 + count * 2 > v.byteLength) throw new TypeError("invalid GSUB reverse replacement");
      current.id = v.getUint16(cursor + 2 + coverage * 2);
      return node.next;
    }
    if (type === 1) {
      if (format === 1) current.id = (current.id + v.getInt16(offset + 4)) & 0xffff;
      else if (format === 2) {
        const count = v.getUint16(offset + 4);
        if (coverage >= count || offset + 6 + count * 2 > v.byteLength) throw new TypeError("invalid GSUB single substitution");
        current.id = v.getUint16(offset + 6 + coverage * 2);
      } else throw new TypeError("unsupported GSUB single substitution format");
      return node.next;
    }
    if (type === 2 || type === 3) {
      const count = v.getUint16(offset + 4);
      if (format !== 1 || coverage >= count || offset + 6 + count * 2 > v.byteLength) throw new TypeError("invalid GSUB sequence set");
      const sequence = offset + v.getUint16(offset + 6 + coverage * 2), length = v.getUint16(sequence);
      if (sequence + 2 + length * 2 > v.byteLength) throw new TypeError("truncated GSUB glyph sequence");
      if (type === 3) {
        if (!length) throw new TypeError("empty GSUB alternate set");
        current.id = v.getUint16(sequence + 2); return node.next;
      }
      const next = node.next;
      if (!length) {
        node.previous!.next = next;
        if (next) next.previous = node.previous;
        node.removed = true;
      } else {
        current.id = v.getUint16(sequence + 2);
        allocate((length - 1) * (current.indic ? 15 : 8));
        let previous = node;
        for (let i = 1; i < length; i++) {
          if (step()) yield;
          const inserted: GlyphNode = { glyph: { ...current, ...(current.indic ? { indic: { ...current.indic } } : {}), id: v.getUint16(sequence + 2 + i * 2) }, previous, next };
          previous.next = inserted; previous = inserted;
        }
        if (next) next.previous = previous;
      }
      return next;
    }
    if (type !== 4 || format !== 1) throw new TypeError("unsupported GSUB substitution lookup");
    const count = v.getUint16(offset + 4);
    if (coverage >= count || offset + 6 + count * 2 > v.byteLength) throw new TypeError("invalid GSUB ligature set");
    const set = offset + v.getUint16(offset + 6 + coverage * 2), ligatures = v.getUint16(set);
    if (set + 2 + ligatures * 2 > v.byteLength) throw new TypeError("truncated GSUB ligature set");
    for (let i = 0; i < ligatures; i++) {
      if (step()) yield;
      const ligature = set + v.getUint16(set + 2 + i * 2), components = v.getUint16(ligature + 2);
      if (!components) throw new TypeError("invalid GSUB ligature components");
      const last = yield* this.match(node, 1, components - 1, ligature + 4, 1, offset, 0, flags, filter, step);
      if (!last) continue;
      // Remove only matched components; ignored marks keep their relative order.
      let cursor = node.next, owner = current, component = 0, total = current.ligatureComponents ?? 1;
      const end = last.next;
      while (cursor && cursor !== end && last !== node) {
        if (step()) yield;
        if (this.ignored(cursor.glyph!.id, flags, filter)) {
          const association = cursor.glyph!.markLigature;
          if (this.isMark(cursor.glyph!.id)) {
            allocate(2);
            cursor.glyph!.markLigature = { glyph: current, component: association?.glyph === owner ? component + association.component : total - 1 };
          }
        } else {
          owner = cursor.glyph!;
          if (current.indic && owner.indic?.base) { current.indic.base = true; current.indic.half = !!owner.indic.half; }
          // A non-base component can carry an explicit halant+ZWJ half request.
          else if (current.indic && owner.indic?.half) current.indic.half = true;
          component = total; total += owner.ligatureComponents ?? 1;
          cursor.previous!.next = cursor.next;
          if (cursor.next) cursor.next.previous = cursor.previous;
          cursor.removed = true;
        }
        cursor = cursor.next;
      }
      // Marks already attached to a consumed ligature retain their component.
      for (let trailing = end; trailing?.glyph && this.isMark(trailing.glyph.id); trailing = trailing.next) {
        if (step()) yield;
        const association = trailing.glyph.markLigature;
        allocate(2);
        trailing.glyph.markLigature = { glyph: current, component: association?.glyph === owner ? component + association.component : total - 1 };
      }
      if (current.indic) current.indic.ligated = true;
      current.ligatureComponents = total;
      current.id = v.getUint16(ligature);
      return node.next;
    }
    return null;
  }

  private *lookup(index: number, node: GlyphNode, depth: number, step: () => boolean, allocate: (count: number) => void): Generator<void, GlyphNode | null | undefined> {
    if (step()) yield;
    if (depth >= 64) throw new TypeError("GSUB contextual lookup nesting limit exceeded");
    const v = this.view, list = v.getUint16(8), lookupCount = v.getUint16(list);
    if (index >= lookupCount) throw new TypeError("invalid GSUB lookup index");
    const lookup = list + v.getUint16(list + 2 + index * 2), type = v.getUint16(lookup), flags = v.getUint16(lookup + 2), count = v.getUint16(lookup + 4);
    if (flags & 0xe0) throw new TypeError("invalid GSUB lookup flags");
    const filter = flags & 16 ? v.getUint16(lookup + 6 + count * 2) : 0;
    if (this.ignored(node.glyph!.id, flags, filter)) return null;
    for (let i = 0; i < count; i++) {
      if (step()) yield;
      const next = yield* this.substitute(type, lookup + v.getUint16(lookup + 6 + i * 2), node, flags, filter, depth, step, allocate);
      if (next !== null) return next;
    }
    return null;
  }

  *apply(glyphs: GlyphPosition[], vertical: boolean, step: () => boolean, allocate: (count: number) => void, script = 0x6c61746e, language = 0, features?: readonly number[], accept?: (glyph: GlyphPosition) => boolean): Generator<void> {
    // Common composition and localization apply in both writing orientations.
    const tags = [0x63636d70, 0x6c6f636c, 0x726c6967]; // ccmp, locl, rlig
    if (vertical) tags.push(0x76657274, 0x76727432); // vert, vrt2
    else tags.push(0x6c696761, 0x636c6967); // liga, clig
    // Arabic form masks and contextual alternates run after composition,
    // with required ligatures applied to the selected joining forms.
    const stages = features ? [features] : !vertical && script === 0x61726162
      ? [[0x63636d70, 0x6c6f636c], [0x69736f6c], [0x66696e61], [0x6d656469], [0x696e6974], [0x726c6967], [0x63616c74], [0x6c696761, 0x636c6967]]
      : [tags];
    // A linked buffer makes nested insertions/deletions proportional to the
    // affected glyphs, without moving the rest of the text after every match.
    allocate(1 + glyphs.length * 3);
    const head: GlyphNode = {}; let tail = head;
    for (const glyph of glyphs) { if (step()) yield; const node: GlyphNode = { glyph, previous: tail }; tail.next = node; tail = node; }
    const v = this.view, list = v.getUint16(8), lookupCount = v.getUint16(list);
    for (let stage = 0; stage < stages.length; stage++) {
      const selected = yield* this.lookups(stages[stage]!, step, allocate, script, language, stage === 0 && (!features || features.includes(0x63636d70)));
      if (!selected) continue;
      // Stages 1–4 select isol, fina, medi and init on individual glyphs.
      const form = stages.length > 1 && stage >= 1 && stage <= 4 ? stages[stage]![0] : undefined;
      for (const index of [...selected].sort((a, b) => a - b)) {
        if (step()) yield;
        if (index >= lookupCount) throw new TypeError("invalid GSUB lookup index");
        const lookup = list + v.getUint16(list + 2 + index * 2), type = v.getUint16(lookup), count = v.getUint16(lookup + 4);
        const reverse = type === 8 || type === 7 && count > 0 && v.getUint16(lookup + v.getUint16(lookup + 6) + 2) === 8;
        let node = head.next;
        if (reverse) while (node?.next) { if (step()) yield; node = node.next; }
        while (node?.glyph) {
          if (step()) yield;
          const next = form && node.glyph.form !== form || accept && !accept(node.glyph) ? null : yield* this.lookup(index, node, 0, step, allocate);
          node = reverse ? node.previous : next === null ? node.next : next;
        }
      }
    }
    glyphs.length = 0;
    for (let node = head.next; node; node = node.next) { if (step()) yield; allocate(1); glyphs.push(node.glyph!); }
  }
}
