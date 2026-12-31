import categories from "./devanagari-categories.json" with { type: "json" };
import type { GlyphPosition } from "./gpos.js";
import type { GlyphSubstitution } from "./gsub.js";

// Unicode 17: https://www.unicode.org/Public/17.0.0/ucd/IndicSyllabicCategory.txt
// Shaping follows the OpenType dev2 model.
// https://learn.microsoft.com/en-us/typography/script-development/devanagari
function category(code: number): string {
  let lower = 0, upper = categories.length;
  while (lower < upper) {
    const mid = (lower + upper) >>> 1, row = categories[mid]!;
    if (code < (row[0] as number)) upper = mid;
    else if (code > (row[1] as number)) lower = mid + 1;
    else return row[2] as string;
  }
  return "";
}

function consonant(glyph: GlyphPosition): boolean {
  const kind = category(glyph.indic!.code);
  return kind === "Consonant" || kind === "Consonant_Dead" || kind === "Consonant_With_Stacker";
}

function baseCharacter(glyph: GlyphPosition): boolean {
  const code = glyph.indic!.code;
  return consonant(glyph) || category(code) === "Vowel_Independent" || code === 0x25cc || code === 0xa0;
}

/** Each syllable owns its substitutions; no lookup can consume its neighbour. */
export function* shapeDevanagari(glyphs: GlyphPosition[], substitution: GlyphSubstitution | undefined, glyphId: (code: number) => number, vertical: boolean, language: number, step: () => boolean, allocate: (count: number) => void): Generator<void> {
  allocate(glyphs.length);
  const source = glyphs.slice(); glyphs.length = 0;
  const belowForms = new Map<number, boolean>();
  for (let start = 0; start < source.length;) {
    if (step()) yield;
    let end = start + 1, halant = source[start]!.indic!.code === 0x94d;
    const first = source[start]!, initialCategory = category(first.indic!.code);
    let prefixEnd = start;
    if (first.indic!.code === 0x930 && source[start + 1]?.indic?.code === 0x94d) {
      prefixEnd = start + 2;
      if (source[prefixEnd]?.joinControl) prefixEnd++;
    }
    const brokenPrefix = prefixEnd > start && category(source[prefixEnd]?.indic?.code ?? 0) === "Vowel_Dependent";
    let finalSigns = initialCategory === "Bindu" || initialCategory === "Visarga" || initialCategory === "Cantillation_Mark";
    if (initialCategory !== "Number" && initialCategory !== "Avagraha" && (initialCategory || baseCharacter(first))) {
      while (end < source.length) {
        if (step()) yield;
        const glyph = source[end]!, code = glyph.indic!.code, kind = category(code);
        if (baseCharacter(glyph)) {
          if (!halant || finalSigns) break;
          halant = false;
        } else if (code === 0x94d) {
          if (finalSigns) break;
          halant = true;
        } else if (glyph.joinControl || kind === "Nukta") {
          if (glyph.joinControl === 0x200c && halant && !brokenPrefix) { end++; break; }
        } else if (kind === "Vowel_Dependent") {
          if (finalSigns || halant && !brokenPrefix) break;
          halant = false;
        } else if (kind === "Bindu" || kind === "Visarga" || kind === "Cantillation_Mark") {
          finalSigns = true; halant = false;
        } else break;
        end++;
      }
    }
    allocate(end - start);
    const syllable = source.slice(start, end); start = end;
    if (brokenPrefix || !baseCharacter(first) && initialCategory && initialCategory !== "Number" && initialCategory !== "Avagraha") {
      const id = glyphId(0x25cc);
      if (id) { allocate(10); syllable.unshift({ id, x: 0, y: 0, advanceX: 0, advanceY: 0, indic: { code: 0x25cc } }); }
    }
    if (substitution) yield* substitution.apply(syllable, vertical, step, allocate, 0x64657661, language, [0x63636d70, 0x6c6f636c]);
    let base = -1;
    let reph = syllable[0]?.indic?.code === 0x930 && syllable[1]?.indic?.code === 0x94d && !syllable[2]?.joinControl && syllable.length > 2 ? syllable[0] : undefined;
    const initialReph = reph;
    for (let i = syllable.length - 1; i >= 0; i--) {
      if (step()) yield;
      const glyph = syllable[i]!;
      // Halant+ZWJ ends the base search: preceding consonants stay half forms.
      if (glyph.joinControl === 0x200d && syllable[i - 1]?.indic?.code === 0x94d) {
        if (base < 0 && !reph) base = syllable.length;
        break;
      }
      if (!baseCharacter(glyph) || glyph === reph) continue;
      base = i;
      if (!consonant(glyph) || i === 0 || syllable[i - 1]?.joinControl || !substitution) break;
      let below = belowForms.get(glyph.id);
      if (below === undefined) {
        allocate(20);
        const probe: GlyphPosition[] = [{ id: glyphId(0x94d), x: 0, y: 0, advanceX: 0, advanceY: 0 }, { id: glyph.id, x: 0, y: 0, advanceX: 0, advanceY: 0 }];
        yield* substitution.apply(probe, vertical, step, allocate, 0x64657661, language, [0x626c7766, 0x70737466]);
        below = probe.length === 1;
        belowForms.set(glyph.id, below);
      }
      if (!below) break;
    }
    if (base < 0) { base = 0; reph = undefined; }
    if (syllable[base]?.indic) syllable[base]!.indic!.base = true;
    for (let i = 0; i < syllable.length; i++) {
      if (step()) yield;
      const glyph = syllable[i]!;
      // A trailing ZWJ requests a half form even without a following base.
      const requested = (!initialReph || reph !== undefined) && syllable[i + 1]?.indic?.code === 0x94d && syllable[i + 2]?.joinControl === 0x200d;
      glyph.indic!.half = (i < base && glyph !== reph || requested) && syllable[i + 2]?.joinControl !== 0x200c;
    }
    // Initially I-matra precedes the half forms, while Ra+halant stays first.
    allocate(syllable.length);
    const matras: GlyphPosition[] = [], rest: GlyphPosition[] = [];
    for (const glyph of syllable) { if (step()) yield; (glyph.indic!.code === 0x93f ? matras : rest).push(glyph); }
    const prefix = reph ? 2 : 0;
    syllable.length = 0;
    for (let i = 0; i <= rest.length; i++) {
      if (step()) yield;
      if (i === prefix) for (const glyph of matras) { if (step()) yield; syllable.push(glyph); }
      if (i < rest.length) syllable.push(rest[i]!);
    }
    if (substitution) {
      for (const feature of [0x6e756b74, 0x616b686e, 0x72706866, 0x726b7266, 0x626c7766, 0x68616c66, 0x76617475, 0x636a6374]) {
        const before = reph?.id, components = reph?.ligatureComponents;
        yield* substitution.apply(syllable, vertical, step, allocate, 0x64657661, language, [feature],
          feature === 0x72706866 ? glyph => glyph === reph : feature === 0x68616c66 ? glyph => !!glyph.indic?.half : undefined);
        if (feature === 0x72706866 && reph && (reph.id !== before || reph.ligatureComponents !== components)) reph.indic!.reph = true;
      }
    }
    // An unconsumed halant blocks a pre-base matra from crossing that consonant.
    base = -1;
    for (let i = 0; i < syllable.length; i++) { if (step()) yield; if (syllable[i]!.indic?.base) { base = i; break; } }
    let matraTarget = -1, rephTarget = -1;
    for (let i = 0; i < base; i++) {
      if (step()) yield;
      const glyph = syllable[i]!;
      if (glyph.indic!.code === 0x94d && !glyph.indic!.ligated) {
        matraTarget = i;
        if (syllable[i + 1]?.joinControl) matraTarget++;
        if (rephTarget < 0) rephTarget = matraTarget;
      }
    }
    const rephTargetGlyph = rephTarget >= 0 ? syllable[rephTarget] : undefined;
    if (matraTarget >= 0) {
      allocate(syllable.length);
      const reordered: GlyphPosition[] = [];
      for (let i = 0; i < syllable.length; i++) {
        if (step()) yield;
        const glyph = syllable[i]!;
        if (glyph.indic!.code !== 0x93f) reordered.push(glyph);
        if (i === matraTarget) for (const matra of matras) { if (step()) yield; reordered.push(matra); }
      }
      syllable.length = 0;
      for (const glyph of reordered) { if (step()) yield; syllable.push(glyph); }
    }
    if (reph?.indic?.reph) {
      // Devanagari places reph after below-base/matra forms, before final signs.
      const targetGlyph = rephTargetGlyph;
      allocate(syllable.length);
      const reordered: GlyphPosition[] = []; let placed = false;
      for (const glyph of syllable) {
        if (step()) yield;
        if (glyph === reph) continue;
        const kind = category(glyph.indic!.code);
        if (!placed && !targetGlyph && (kind === "Bindu" || kind === "Visarga" || kind === "Cantillation_Mark")) { reordered.push(reph); placed = true; }
        reordered.push(glyph);
        if (glyph === targetGlyph) { reordered.push(reph); placed = true; }
      }
      if (!placed) reordered.push(reph);
      syllable.length = 0;
      for (const glyph of reordered) { if (step()) yield; syllable.push(glyph); }
    }
    if (substitution) yield* substitution.apply(syllable, vertical, step, allocate, 0x64657661, language,
      [0x70726573, 0x61627673, 0x626c7773, 0x70737473, 0x68616c6e, 0x63616c74, 0x726c6967, ...(vertical ? [0x76657274, 0x76727432] : [0x6c696761, 0x636c6967])]);
    for (const glyph of syllable) { if (step()) yield; allocate(1); glyphs.push(glyph); }
  }
}
