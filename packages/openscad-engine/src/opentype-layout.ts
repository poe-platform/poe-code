// OpenType's newer Indic/Myanmar layout tables take precedence when present.
const modernScripts: Readonly<Record<number, number>> = {
  0x62656e67: 0x626e6732, // beng → bng2
  0x64657661: 0x64657632, // deva → dev2
  0x67756a72: 0x676a7232, // gujr → gjr2
  0x67757275: 0x67757232, // guru → gur2
  0x6b6e6461: 0x6b6e6432, // knda → knd2
  0x6d6c796d: 0x6d6c6d32, // mlym → mlm2
  0x6d796d72: 0x6d796d32, // mymr → mym2
  0x6f727961: 0x6f727932, // orya → ory2
  0x74616d6c: 0x746d6c32, // taml → tml2
  0x74656c75: 0x74656c32 // telu → tel2
};

/** Shared OpenType layout coverage, feature selection and mark filtering. */
export class OpenTypeLayout {
  protected readonly view: DataView;
  protected readonly definitions?: DataView;
  constructor(bytes: Uint8Array, definitions?: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (this.view.getUint16(0) !== 1) throw new TypeError("unsupported OpenType layout version");
    if (definitions) this.definitions = new DataView(definitions.buffer, definitions.byteOffset, definitions.byteLength);
  }

  protected coverage(v: DataView, offset: number, glyph: number): number {
    const format = v.getUint16(offset), count = v.getUint16(offset + 2);
    const width = format === 1 ? 2 : format === 2 ? 6 : 0;
    if (!width || offset + 4 + count * width > v.byteLength) throw new TypeError("invalid OpenType layout coverage");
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

  protected glyphClass(v: DataView, offset: number, glyph: number): number {
    if (!offset) return 0;
    const format = v.getUint16(offset);
    if (format === 1) {
      const first = v.getUint16(offset + 2), count = v.getUint16(offset + 4);
      if (offset + 6 + count * 2 > v.byteLength) throw new TypeError("truncated OpenType layout classes");
      return glyph < first || glyph >= first + count ? 0 : v.getUint16(offset + 6 + (glyph - first) * 2);
    }
    if (format !== 2) throw new TypeError("unsupported OpenType layout class format");
    const count = v.getUint16(offset + 2);
    if (offset + 4 + count * 6 > v.byteLength) throw new TypeError("truncated OpenType layout class ranges");
    let lower = 0, upper = count;
    while (lower < upper) {
      const mid = (lower + upper) >>> 1, record = offset + 4 + mid * 6;
      if (glyph < v.getUint16(record)) upper = mid;
      else if (glyph > v.getUint16(record + 2)) lower = mid + 1;
      else return v.getUint16(record + 4);
    }
    return 0;
  }

  protected ignored(glyph: number, flags: number, filter: number): boolean {
    const v = this.definitions;
    if (!v) return false;
    const kind = this.glyphClass(v, v.getUint16(4), glyph);
    if (kind === 1 && flags & 2 || kind === 2 && flags & 4 || kind === 3 && flags & 8) return true;
    if (kind !== 3) return false;
    if (flags & 16) {
      if (v.getUint16(2) < 2) throw new TypeError("OpenType layout filtering requires GDEF mark sets");
      const sets = v.getUint16(12);
      if (!sets || v.getUint16(sets) !== 1 || filter >= v.getUint16(sets + 2)) throw new TypeError("invalid GDEF mark set");
      return this.coverage(v, sets + v.getUint32(sets + 4 + filter * 4), glyph) < 0;
    }
    return !!(flags >>> 8) && this.glyphClass(v, v.getUint16(10), glyph) !== flags >>> 8;
  }

  isMark(glyph: number): boolean {
    const v = this.definitions;
    return !!v && this.glyphClass(v, v.getUint16(4), glyph) === 3;
  }

  protected *lookups(tags: readonly number[], step: () => boolean, allocate: (count: number) => void, scriptTag: number, languageTag: number, includeRequired = true): Generator<void, Set<number> | undefined> {
    const v = this.view, scripts = v.getUint16(4), features = v.getUint16(6);
    const scriptCount = v.getUint16(scripts); let script = 0, modern = 0, fallback = 0, latin = 0;
    for (let i = 0; i < scriptCount; i++) {
      if (step()) yield;
      const record = scripts + 2 + i * 6, tag = v.getUint32(record);
      if (tag === scriptTag) script = scripts + v.getUint16(record + 4);
      if (tag === modernScripts[scriptTag]) modern = scripts + v.getUint16(record + 4);
      if (tag === 0x44464c54) fallback = scripts + v.getUint16(record + 4); // DFLT
      if (tag === 0x6c61746e) latin = scripts + v.getUint16(record + 4); // latn
    }
    script = modern || script || fallback || latin;
    if (!script) return undefined;
    let languageOffset = v.getUint16(script);
    const languageCount = v.getUint16(script + 2);
    for (let i = 0; i < languageCount; i++) {
      if (step()) yield;
      const record = script + 4 + i * 6;
      if (v.getUint32(record) === languageTag) { languageOffset = v.getUint16(record + 4); break; }
    }
    if (!languageOffset) return undefined;
    const language = script + languageOffset, featureCount = v.getUint16(language + 4), totalFeatures = v.getUint16(features);
    const selected = new Set<number>(); let available = false;
    for (let i = includeRequired ? -1 : 0; i < featureCount; i++) {
      if (step()) yield;
      const index = v.getUint16(language + (i < 0 ? 2 : 6 + i * 2));
      if (i < 0 && index === 0xffff) continue;
      if (index >= totalFeatures) throw new TypeError("invalid OpenType layout feature index");
      const record = features + 2 + index * 6;
      if (i >= 0 && !tags.includes(v.getUint32(record))) continue;
      available = true;
      const feature = features + v.getUint16(record + 4), count = v.getUint16(feature + 2);
      for (let j = 0; j < count; j++) {
        if (step()) yield;
        const index = v.getUint16(feature + 4 + j * 2);
        if (!selected.has(index)) { allocate(1); selected.add(index); }
      }
    }
    return available ? selected : undefined;
  }
}
