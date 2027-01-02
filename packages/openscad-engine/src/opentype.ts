import { indicBlocks, shapeIndic } from "./text-indic.js";
import type { GeometryBudget } from "./geometry-budget.js";
import { CffFont } from "./cff.js";
import { variationDelta } from "./font-variations.js";
import { GlyphPositioning, type GlyphPosition } from "./gpos.js";
import { GlyphSubstitution } from "./gsub.js";
import { glyphAdvance, hintedGlyph, verticalGlyphMetrics } from "./truetype.js";

export interface FontPoint { x: number; y: number; on: boolean; cubic?: boolean }

/** Read SFNT layout tables directly; isolate TrueType hinting in bounded WASM. */
export class OpenTypeFont {
  private readonly view: DataView;
  private readonly tables = new Map<string, { offset: number; length: number }>();
  readonly unitsPerEm: number;
  readonly glyphCount: number;
  readonly family: string;
  readonly families: readonly string[];
  readonly style: string;
  readonly instances: { style: string; index: number; weight: number; width: number; slant: number }[] = [];
  private readonly longLocations: boolean;
  private readonly metricsCount: number;
  private readonly verticalMetricsCount: number;
  private readonly verticalAdvance: number;
  private readonly cmap: number;
  private readonly cmapFormat: number;
  private readonly cmapEnd: number;
  private readonly cff?: CffFont;
  private readonly variationCoordinates: readonly number[];
  private readonly positioning?: GlyphPositioning;
  private readonly substitution?: GlyphSubstitution;
  readonly outlineUnit: number;

  constructor(readonly bytes: Uint8Array, readonly instance = 0) {
    if (!Number.isInteger(instance) || instance < 0 || instance > 0x7fff) throw new TypeError("invalid named font instance");
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 12 || ![0x00010000, 0x4f54544f].includes(this.view.getUint32(0))) throw new TypeError("font must contain TrueType or CFF outlines");
    const count = this.view.getUint16(4);
    if (12 + count * 16 > bytes.length) throw new TypeError("truncated font directory");
    for (let i = 0; i < count; i++) {
      const record = 12 + i * 16, tag = String.fromCharCode(...bytes.subarray(record, record + 4));
      const offset = this.view.getUint32(record + 8), length = this.view.getUint32(record + 12);
      if (offset + length > bytes.length) throw new TypeError("font table exceeds input bytes");
      this.tables.set(tag, { offset, length });
    }
    const head = this.table("head", 54), hhea = this.table("hhea", 36);
    this.unitsPerEm = this.view.getUint16(head + 18);
    if (!this.unitsPerEm) throw new TypeError("font units per em must be nonzero");
    this.longLocations = this.view.getInt16(head + 50) === 1;
    this.metricsCount = this.view.getUint16(hhea + 34);
    this.glyphCount = this.view.getUint16(this.table("maxp", 6) + 4);
    if (!this.metricsCount || this.metricsCount > this.glyphCount) throw new TypeError("invalid font metric count");
    this.table("hmtx", this.metricsCount * 4 + (this.glyphCount - this.metricsCount) * 2);
    const cff = this.tables.get("CFF ") ?? this.tables.get("CFF2");
    if (!cff) { this.table("loca", (this.glyphCount + 1) * (this.longLocations ? 4 : 2)); this.table("glyf", 0); }
    this.outlineUnit = cff ? 138889 / this.unitsPerEm / 100000 : 1 / 100000;
    const gpos = this.tables.get("GPOS"), gdef = this.tables.get("GDEF");
    const gsub = this.tables.get("GSUB");
    if (gsub) this.substitution = new GlyphSubstitution(bytes.subarray(gsub.offset, gsub.offset + gsub.length), gdef && bytes.subarray(gdef.offset, gdef.offset + gdef.length));
    this.verticalMetricsCount = this.tables.has("vhea") ? this.view.getUint16(this.table("vhea", 36) + 34) : 0;
    if (this.tables.has("vhea")) {
      if (!this.verticalMetricsCount || this.verticalMetricsCount > this.glyphCount) throw new TypeError("invalid vertical font metric count");
      this.table("vmtx", this.verticalMetricsCount * 4 + (this.glyphCount - this.verticalMetricsCount) * 2);
    }
    const os2 = this.tables.get("OS/2");
    this.verticalAdvance = os2 && os2.length >= 72
      ? this.view.getInt16(os2.offset + 68) - this.view.getInt16(os2.offset + 70)
      : this.view.getInt16(hhea + 4) - this.view.getInt16(hhea + 6);
    const cmap = this.table("cmap", 4), maps = this.view.getUint16(cmap + 2);
    if (4 + maps * 8 > this.tables.get("cmap")!.length) throw new TypeError("truncated cmap directory");
    let selected = 0, format = 0, priority = -1;
    for (let i = 0; i < maps; i++) {
      const record = cmap + 4 + i * 8, platform = this.view.getUint16(record), encoding = this.view.getUint16(record + 2), offset = cmap + this.view.getUint32(record + 4);
      if (offset + 2 > cmap + this.tables.get("cmap")!.length) throw new TypeError("invalid cmap offset");
      const kind = this.view.getUint16(offset);
      const rank = (kind === 12 ? 10 : kind === 4 ? 0 : -100) + (platform === 3 && (encoding === 1 || encoding === 10) ? 2 : platform === 0 ? 1 : -100);
      if (rank > priority) { selected = offset; format = kind; priority = rank; }
    }
    if (!selected) throw new TypeError("font has no Unicode character map");
    this.cmap = selected; this.cmapFormat = format;
    const tableEnd = cmap + this.tables.get("cmap")!.length;
    if (selected + 16 > tableEnd) throw new TypeError("truncated character map");
    const length = format === 12 ? this.view.getUint32(selected + 4) : this.view.getUint16(selected + 2);
    this.cmapEnd = selected + length;
    if (length < 16 || this.cmapEnd > tableEnd) throw new TypeError("invalid character map length");
    if (format === 12) {
      const groups = this.view.getUint32(selected + 12);
      if (16 + groups * 12 > length) throw new TypeError("truncated character map groups");
      let previous = -1;
      for (let i = 0; i < groups; i++) {
        const record = selected + 16 + i * 12, start = this.view.getUint32(record), end = this.view.getUint32(record + 4);
        if (start <= previous || end < start || end > 0x10ffff) throw new TypeError("unordered character map groups");
        previous = end;
      }
    } else {
      const twiceCount = this.view.getUint16(selected + 6), count = twiceCount / 2;
      if (!count || twiceCount % 2 || 16 + count * 8 > length) throw new TypeError("invalid character map segments");
      let previous = -1;
      for (let i = 0; i < count; i++) {
        const end = this.view.getUint16(selected + 14 + i * 2), start = this.view.getUint16(selected + 16 + count * 2 + i * 2);
        if (end < start || start <= previous) throw new TypeError("unordered character map segments");
        previous = end;
      }
    }
    const names = new Map<number, string>(), naming = this.tables.get("name");
    if (naming) {
      const base = this.table("name", 6), count = this.view.getUint16(base + 2), strings = this.view.getUint16(base + 4);
      if (6 + count * 12 > naming.length || strings > naming.length) throw new TypeError("invalid font naming table");
      for (let i = 0; i < count; i++) {
        const record = base + 6 + i * 12, platform = this.view.getUint16(record), language = this.view.getUint16(record + 4), id = this.view.getUint16(record + 6);
        const length = this.view.getUint16(record + 8), start = strings + this.view.getUint16(record + 10);
        if (start + length > naming.length) throw new TypeError("font name exceeds table");
        if (platform !== 0 && platform !== 3 || names.has(id) && language !== 0x409) continue;
        names.set(id, new TextDecoder("utf-16be").decode(bytes.subarray(base + start, base + start + length)));
      }
    }
    this.family = names.get(16) ?? names.get(1) ?? "";
    this.families = [...new Set([this.family, names.get(1) ?? this.family])];
    this.style = names.get(17) ?? names.get(2) ?? "Regular";
    const coordinates: number[] = [];
    if (this.tables.has("fvar")) {
      const base = this.table("fvar", 16), length = this.tables.get("fvar")!.length;
      const offset = this.view.getUint16(base + 4), axes = this.view.getUint16(base + 8), axisSize = this.view.getUint16(base + 10);
      const count = this.view.getUint16(base + 12), size = this.view.getUint16(base + 14), start = offset + axes * axisSize;
      if (offset < 16 || axisSize < 20 || size < 4 + axes * 4 || start + count * size > length || count > 0x7fff)
        throw new TypeError("invalid named font instance table");
      let weightAxis = -1, widthAxis = -1, italicAxis = -1, slantAxis = -1;
      for (let i = 0; i < axes; i++) {
        const tag = this.view.getUint32(base + offset + i * axisSize);
        if (tag === 0x77676874) weightAxis = i; // wght
        else if (tag === 0x77647468) widthAxis = i; // wdth
        else if (tag === 0x6974616c) italicAxis = i; // ital
        else if (tag === 0x736c6e74) slantAxis = i; // slnt
      }
      const weight = os2 && os2.length >= 8 ? this.view.getUint16(os2.offset + 4) : 400;
      const width = os2 && os2.length >= 8 ? [50, 62.5, 75, 87.5, 100, 112.5, 125, 150, 200][this.view.getUint16(os2.offset + 6) - 1] ?? 100 : 100;
      const flags = os2 && os2.length >= 64 ? this.view.getUint16(os2.offset + 62) : this.view.getUint16(head + 44) >> 1 & 1;
      this.instances.push({ style: this.style.toLowerCase(), index: 0, weight, width, slant: flags & 1 ? 100 : flags & 512 ? 110 : 0 });
      for (let i = 0; i < count; i++) {
        const record = base + start + i * size, name = names.get(this.view.getUint16(record));
        const italic = italicAxis >= 0 ? this.view.getInt32(record + 4 + italicAxis * 4) > 0 : !!(flags & 1);
        const oblique = slantAxis >= 0 ? this.view.getInt32(record + 4 + slantAxis * 4) !== 0 : !!(flags & 512);
        let isDefault = true;
        for (let axis = 0; axis < axes; axis++)
          if (this.view.getInt32(record + 4 + axis * 4) !== this.view.getInt32(base + offset + axis * axisSize + 8)) isDefault = false;
        // Fontconfig exposes default coordinates through the base face's SFNT
        // name, even when fvar assigns a different name to those coordinates.
        if (name && !isDefault && (!cff || this.tables.has("CFF2"))) this.instances.push({ style: name.toLowerCase(), index: i + 1,
          weight: weightAxis < 0 ? weight : this.view.getInt32(record + 4 + weightAxis * 4) / 65536,
          width: widthAxis < 0 ? width : this.view.getInt32(record + 4 + widthAxis * 4) / 65536,
          slant: italic ? 100 : oblique ? 110 : 0 });
        if (instance === i + 1 && name) this.style = name;
      }
      if (instance > count) throw new TypeError("invalid named font instance");
      for (let i = 0; i < axes; i++) {
        const axis = base + offset + i * axisSize;
        const min = this.view.getInt32(axis + 4), normal = this.view.getInt32(axis + 8), max = this.view.getInt32(axis + 12);
        if (min > normal || normal > max) throw new TypeError("invalid font variation axis");
        const value = instance ? this.view.getInt32(base + start + (instance - 1) * size + 4 + i * 4) : normal;
        const normalized = value === normal ? 0 : value < normal ? Math.max(-1, (value - normal) / (normal - min)) : Math.min(1, (value - normal) / (max - normal));
        coordinates.push(Math.sign(normalized) * Math.round(Math.abs(normalized) * 65536));
      }
      if (this.tables.has("avar")) {
        const base = this.table("avar", 8), end = base + this.tables.get("avar")!.length;
        if (this.view.getUint32(base) !== 0x10000 || this.view.getUint16(base + 6) !== axes) throw new TypeError("unsupported font axis mapping");
        let cursor = base + 8;
        for (let i = 0; i < axes; i++) {
          if (cursor + 2 > end) throw new TypeError("truncated font axis mapping");
          const count = this.view.getUint16(cursor); cursor += 2;
          if (cursor + count * 4 > end) throw new TypeError("truncated font axis mapping");
          let previous = -65536, mapped = -65536;
          const value = coordinates[i]!;
          for (let j = 0; j < count; j++, cursor += 4) {
            const from = this.view.getInt16(cursor) * 4, to = this.view.getInt16(cursor + 2) * 4;
            if (from < previous || from > 65536 || to < -65536 || to > 65536) throw new TypeError("invalid font axis mapping");
            if (value === from) coordinates[i] = to;
            else if (value > previous && value < from) {
              const delta = (to - mapped) * (value - previous) / (from - previous);
              coordinates[i] = mapped + Math.sign(delta) * Math.round(Math.abs(delta));
            }
            previous = from; mapped = to;
          }
        }
      }
    }
    this.variationCoordinates = coordinates.map(value => value / 65536);
    // Outlines and advances retain 16.16 coordinates; the FT shaping backend
    // truncates them to F2DOT14 for layout tables.
    for (let i = 0; i < coordinates.length; i++) coordinates[i] = Math.floor(coordinates[i]! / 4) / 16384;
    if (instance && !this.tables.has("fvar"))
      throw new TypeError("invalid named font instance");
    if (cff) this.cff = new CffFont(bytes.subarray(cff.offset, cff.offset + cff.length), this.glyphCount, this.unitsPerEm, this.variationCoordinates);
    if (gpos) this.positioning = new GlyphPositioning(bytes.subarray(gpos.offset, gpos.offset + gpos.length), gdef && bytes.subarray(gdef.offset, gdef.offset + gdef.length), 138889 / this.unitsPerEm, coordinates);
  }

  private table(name: string, minimum: number): number {
    const table = this.tables.get(name);
    if (!table || table.length < minimum) throw new TypeError(`missing or truncated font table '${name}'`);
    return table.offset;
  }

  glyphId(code: number): number {
    const v = this.view, offset = this.cmap;
    if (this.cmapFormat === 12) {
      let lower = 0, upper = v.getUint32(offset + 12);
      while (lower < upper) {
        const mid = Math.floor((lower + upper) / 2), record = offset + 16 + mid * 12, start = v.getUint32(record), end = v.getUint32(record + 4);
        if (code < start) upper = mid;
        else if (code > end) lower = mid + 1;
        else return v.getUint32(record + 8) + code - start;
      }
      return 0;
    }
    if (code > 0xffff) return 0;
    const count = v.getUint16(offset + 6) / 2, ends = offset + 14, starts = ends + count * 2 + 2, deltas = starts + count * 2, ranges = deltas + count * 2;
    let lower = 0, upper = count;
    while (lower < upper) { const mid = (lower + upper) >>> 1; if (v.getUint16(ends + mid * 2) < code) lower = mid + 1; else upper = mid; }
    if (lower === count || code < v.getUint16(starts + lower * 2)) return 0;
    const delta = v.getInt16(deltas + lower * 2), range = v.getUint16(ranges + lower * 2);
    if (!range) return (code + delta) & 0xffff;
    const address = ranges + lower * 2 + range + (code - v.getUint16(starts + lower * 2)) * 2;
    if (address + 2 > this.cmapEnd) throw new TypeError("character map glyph exceeds subtable");
    const glyph = v.getUint16(address);
    return glyph === 0 ? 0 : (glyph + delta) & 0xffff;
  }

  advance(glyph: number): number {
    if (glyph >= this.glyphCount || !this.metricsCount) return 0;
    return this.view.getUint16(this.table("hmtx", 4) + Math.min(glyph, this.metricsCount - 1) * 4);
  }

  private *advanceVariation(name: "HVAR" | "VVAR", glyph: number, step: () => boolean): Generator<void, number> {
    const table = this.tables.get(name);
    if (!table || !this.instance) return 0;
    const v = new DataView(this.bytes.buffer, this.bytes.byteOffset + table.offset, table.length);
    if (table.length < (name === "HVAR" ? 20 : 24) || v.getUint32(0) !== 0x10000) throw new TypeError("invalid font advance variations");
    const store = v.getUint32(4), map = v.getUint32(8);
    let outer = 0, inner = glyph;
    if (map) {
      const format = v.getUint8(map), entry = v.getUint8(map + 1);
      if (format > 1 || entry & 0xc0) throw new TypeError("invalid font variation mapping");
      const count = format ? v.getUint32(map + 2) : v.getUint16(map + 2), header = format ? 6 : 4;
      const size = (entry >> 4) + 1, bits = (entry & 15) + 1;
      if (!count || map + header + count * size > v.byteLength) throw new TypeError("truncated font variation mapping");
      let index = 0;
      for (let i = 0; i < size; i++) index = index * 256 + v.getUint8(map + header + Math.min(glyph, count - 1) * size + i);
      outer = Math.floor(index / 2 ** bits); inner = index % 2 ** bits;
    }
    return Math.round(yield* variationDelta(v, store, outer, inner, this.variationCoordinates, step));
  }

  *bounds(glyph: number, step: () => boolean, allocate: (count: number) => void): Generator<void, [number, number, number, number] | undefined> {
    if (this.cff) {
      let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
      for (const contour of yield* this.cff.outline(glyph, { step, allocate })) for (const point of contour) {
        if (step()) yield;
        left = Math.min(left, point.x); bottom = Math.min(bottom, point.y);
        right = Math.max(right, point.x); top = Math.max(top, point.y);
      }
      return left === Infinity ? undefined : [left, bottom, right, top];
    }
    const data = this.glyphData(glyph);
    return data ? [data.getInt16(2), data.getInt16(4), data.getInt16(6), data.getInt16(8)] : undefined;
  }

  private *metricVariations(step: () => boolean): Generator<void, { ascent: number; descent: number; lineGap: number }> {
    const result = { ascent: 0, descent: 0, lineGap: 0 }, table = this.tables.get("MVAR");
    if (!table) return result;
    const v = new DataView(this.bytes.buffer, this.bytes.byteOffset + table.offset, table.length);
    if (table.length < 12 || v.getUint32(0) !== 0x10000) throw new TypeError("invalid font metric variations");
    const size = v.getUint16(6), count = v.getUint16(8), store = v.getUint16(10);
    if (size < 8 || 12 + count * size > table.length) throw new TypeError("truncated font metric variations");
    if (!store) return result;
    for (let i = 0; i < count; i++) {
      if (step()) yield;
      const record = 12 + i * size, tag = v.getUint32(record);
      const name = tag === 0x68617363 ? "ascent" : tag === 0x68647363 ? "descent" : tag === 0x686c6770 ? "lineGap" : undefined;
      if (name) result[name] = Math.round(yield* variationDelta(v, store, v.getUint16(record + 4), v.getUint16(record + 6), this.variationCoordinates, step));
    }
    return result;
  }

  *metrics(step: () => boolean): Generator<void, { ascent: number; descent: number; maxAscent: number; maxDescent: number; interline: number }> {
    const hhea = this.table("hhea", 36), head = this.table("head", 54);
    const delta = yield* this.metricVariations(step);
    const ascent = this.view.getInt16(hhea + 4) + delta.ascent, descent = this.view.getInt16(hhea + 6) + delta.descent;
    return { ascent, descent, maxAscent: this.view.getInt16(head + 42), maxDescent: this.view.getInt16(head + 38), interline: ascent - descent + this.view.getInt16(hhea + 8) + delta.lineGap };
  }

  *inkBounds(glyph: number, step: () => boolean, allocate: (count: number) => void): Generator<void, [number, number, number, number] | undefined> {
    let bounds: [number, number, number, number] | undefined;
    if (this.cff) bounds = yield* this.bounds(glyph, step, allocate);
    else { bounds = hintedGlyph(this.bytes, glyph, step, allocate, this.instance).bounds; yield; }
    // Round TrueType's integer 26.6 bounds before conversion to model units.
    // Floating-point scaling first can turn an exact grid edge into another pixel.
    return bounds?.map((value, i) => (i < 2 ? Math.floor : Math.ceil)(this.cff ? value * this.outlineUnit / 0.00064 : value / 64) * 0.00064) as [number, number, number, number] | undefined;
  }

  *verticalMetrics(glyph: number, step: () => boolean, allocate: (count: number) => void): Generator<void, { advance: number; originX: number; originY: number }> {
    if (!this.cff) {
      const metrics = verticalGlyphMetrics(this.bytes, glyph, step, this.instance);
      yield;
      return metrics;
    }
    const bounds = yield* this.bounds(glyph, step, allocate);
    const metric = (value: number): number => Math.round(value * 138889 / this.unitsPerEm);
    const [minX, , , maxY] = bounds ?? [0, 0, 0, 0];
    if (this.verticalMetricsCount && glyph < this.glyphCount) {
      const base = this.table("vmtx", 0), count = this.verticalMetricsCount;
      const advance = this.view.getUint16(base + Math.min(glyph, count - 1) * 4) + (yield* this.advanceVariation("VVAR", glyph, step));
      const bearing = this.view.getInt16(base + (glyph < count ? glyph * 4 + 2 : count * 4 + (glyph - count) * 2));
      const horizontalAdvance = this.advance(glyph) + (yield* this.advanceVariation("HVAR", glyph, step));
      // FT positions vertical glyphs using half the scaled horizontal advance;
      // bearings are scaled separately before their sum forms the origin.
      return { advance: metric(advance), originX: Math.trunc(metric(horizontalAdvance) / 2), originY: metric(maxY) + metric(bearing) };
    }
    const delta = yield* this.metricVariations(step);
    return { advance: metric(this.verticalAdvance + delta.ascent - delta.descent), originX: metric(minX), originY: metric(maxY) };
  }

  kerning(left: number, right: number): number {
    const table = this.tables.get("kern");
    if (!table || table.length < 4 || this.view.getUint16(table.offset) !== 0) return 0;
    const v = this.view, count = v.getUint16(table.offset + 2); let offset = table.offset + 4, result = 0;
    for (let i = 0; i < count; i++) {
      if (offset + 6 > table.offset + table.length) throw new TypeError("truncated kerning table");
      const length = v.getUint16(offset + 2), coverage = v.getUint16(offset + 4);
      if (length < 6 || offset + length > table.offset + table.length) throw new TypeError("invalid kerning subtable length");
      if (coverage === 1) {
        if (length < 14 || 14 + v.getUint16(offset + 6) * 6 > length) throw new TypeError("truncated kerning pairs");
        let lower = 0, upper = v.getUint16(offset + 6); const sought = left * 65536 + right;
        while (lower < upper) {
          const mid = (lower + upper) >>> 1, record = offset + 14 + mid * 6, pair = v.getUint32(record);
          if (sought < pair) upper = mid;
          else if (sought > pair) lower = mid + 1;
          else { result += v.getInt16(record + 4); break; }
        }
      }
      offset += length;
    }
    return result;
  }

  *position(glyphs: GlyphPosition[], step: () => boolean, allocate: (count: number) => void, vertical = false, script = 0x6c61746e, language = 0, rightToLeft = false): Generator<void> {
    if (script in indicBlocks) yield* shapeIndic(glyphs, this.substitution, code => this.glyphId(code), vertical, script, language, step, allocate);
    else if (this.substitution) yield* this.substitution.apply(glyphs, vertical, step, allocate, script, language);
    const layout = this.substitution ?? this.positioning;
    const glyphClasses = this.tables.has("GDEF") && this.view.getUint16(this.table("GDEF", 12) + 4);
    const scale = 138889 / this.unitsPerEm;
    for (const glyph of glyphs) {
      if (step()) yield;
      glyph.advance = this.instance && !this.cff ? glyphAdvance(this.bytes, glyph.id, step, this.instance) / scale
        : Math.round((this.advance(glyph.id) + (yield* this.advanceVariation("HVAR", glyph.id, step))) * scale) / scale;
      // Unicode mark classes are a fallback only when GDEF supplies none.
      glyph.mark = !!(layout?.isMark(glyph.id) || !glyphClasses && glyph.mark) && !glyph.indic?.spacing;
      // Telugu and Kannada fonts retain advances on subscripts and vowel marks.
      if (glyph.mark && !vertical && script !== 0x74656c75 && script !== 0x6b6e6461) glyph.advanceX -= glyph.advance;
    }
    for (const glyph of glyphs) if (glyph.joinControl) {
      if (step()) yield;
      if (!vertical && !glyph.mark) glyph.advanceX -= glyph.advance!;
      glyph.mark = true;
    }
    const kerned = this.positioning && (yield* this.positioning.apply(glyphs, step, allocate, script, language, vertical));
    if (!vertical && !kerned) {
      for (let i = 0; i + 1 < glyphs.length; i++) {
        if (step()) yield;
        glyphs[i]!.advanceX += this.kerning(glyphs[i]!.id, glyphs[i + 1]!.id);
      }
    }
    if (glyphs.some(glyph => glyph.cursiveParent !== undefined)) {
      allocate(glyphs.length * 2);
      const visited = new Uint8Array(glyphs.length), pending: number[] = [];
      for (let i = 0; i < glyphs.length; i++) {
        if (step()) yield;
        let current = i;
        while (glyphs[current]!.cursiveParent !== undefined && visited[current] === 0) {
          if (step()) yield;
          visited[current] = 1; pending.push(current);
          current = glyphs[current]!.cursiveParent!;
        }
        if (visited[current] === 1) throw new TypeError("cyclic GPOS cursive attachment");
        visited[current] = 2;
        while (pending.length) {
          if (step()) yield;
          const index = pending.pop()!, glyph = glyphs[index]!, parent = glyph.cursiveParent!;
          glyph.y += glyphs[parent]!.y;
          visited[index] = 2;
        }
      }
    }
    if (glyphs.some(glyph => glyph.attachment)) {
      allocate(glyphs.length * 2);
      const origins: [number, number][] = []; let x = 0, y = 0;
      for (let index = 0; index < glyphs.length; index++) {
        if (step()) yield;
        const i = rightToLeft ? glyphs.length - index - 1 : index, glyph = glyphs[i]!;
        const metrics = vertical ? yield* this.verticalMetrics(glyph.id, step, allocate) : undefined;
        // GPOS anchors remain in font units; origins arrive on the FT grid.
        const unit = this.unitsPerEm / 138889;
        origins[i] = metrics ? [x - metrics.originX * unit, y - metrics.originY * unit] : [x, y];
        x += (vertical ? 0 : glyph.advance!) + glyph.advanceX;
        y += (metrics && !glyph.joinControl && (!glyph.mark || glyph.indic) ? -metrics.advance * unit : 0) + glyph.advanceY;
      }
      for (let i = 0; i < glyphs.length; i++) {
        if (step()) yield;
        const glyph = glyphs[i]!, attachment = glyph.attachment;
        if (!attachment) continue;
        const parent = glyphs[attachment.parent]!, origin = origins[attachment.parent]!, current = origins[i]!;
        glyph.x += parent.x + attachment.x + origin[0] - current[0];
        glyph.y += parent.y + attachment.y + origin[1] - current[1];
      }
    }
    // Right-to-left substitutions and attachments use logical order. The completed
    // placements are consumed in visual order by both metrics and outlines.
    if (rightToLeft) for (let i = 0; i < Math.floor(glyphs.length / 2); i++) {
      if (step()) yield;
      const j = glyphs.length - i - 1, glyph = glyphs[i]!;
      glyphs[i] = glyphs[j]!; glyphs[j] = glyph;
    }
  }

  private glyphData(glyph: number): DataView | undefined {
    if (glyph >= this.glyphCount) return undefined;
    const v = this.view, locations = this.table("loca", 0), glyf = this.table("glyf", 0);
    const location = (index: number): number => this.longLocations ? v.getUint32(locations + index * 4) : v.getUint16(locations + index * 2) * 2;
    const start = location(glyph), end = location(glyph + 1);
    if (start === end) return undefined;
    if (end < start || end > this.tables.get("glyf")!.length || end - start < 10) throw new TypeError("invalid glyph location");
    return new DataView(this.bytes.buffer, this.bytes.byteOffset + glyf + start, end - start);
  }

  *outline(glyph: number, budget: GeometryBudget): Generator<void, FontPoint[][]> {
    if (this.cff) return yield* this.cff.outline(glyph, budget);
    const result = hintedGlyph(this.bytes, glyph, () => budget.step(), count => budget.allocate(count, 0), this.instance);
    yield;
    return result.contours;
  }
}
