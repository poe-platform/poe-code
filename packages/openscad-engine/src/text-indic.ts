import categories from "./indic-categories.json" with { type: "json" };
import type { GlyphPosition } from "./gpos.js";
import type { GlyphSubstitution } from "./gsub.js";

// Unicode 17: https://www.unicode.org/Public/17.0.0/ucd/IndicSyllabicCategory.txt
// Supported OpenType Indic scripts and their Unicode block starts.
export const indicBlocks: Readonly<Record<number, number>> = {
  0x64657661: 0x900, // Devanagari
  0x62656e67: 0x980, // Bengali
  0x67757275: 0xa00, // Gurmukhi
  0x67756a72: 0xa80, // Gujarati
  0x6f727961: 0xb00, // Odia
  0x74616d6c: 0xb80, // Tamil
  0x74656c75: 0xc00, // Telugu
  0x6b6e6461: 0xc80 // Kannada
};

// Shaping follows the OpenType dev2, bng2, gur2, gjr2, tml2, tel2, knd2 and ory2 models.
// https://learn.microsoft.com/en-us/typography/script-development/devanagari
// https://learn.microsoft.com/en-us/typography/script-development/bengali
// https://learn.microsoft.com/en-us/typography/script-development/telugu
// https://learn.microsoft.com/en-us/typography/script-development/kannada
// https://learn.microsoft.com/en-us/typography/script-development/oriya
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
  return consonant(glyph) || category(code) === "Vowel_Independent" || code === 0x25cc || code === 0xa0
    || code >= 0xbe6 && code <= 0xbef;
}

/** Basic forms stay within syllables; final presentation sees adjacent text. */
export function* shapeIndic(glyphs: GlyphPosition[], substitution: GlyphSubstitution | undefined, glyphId: (code: number) => number, vertical: boolean, script: number, language: number, step: () => boolean, allocate: (count: number) => void): Generator<void> {
  const block = indicBlocks[script]!;
  const halantCode = block + 0x4d;
  const ra = (code: number | undefined): boolean => script !== 0x67757275 && script !== 0x74616d6c && (code === block + 0x30 || script === 0x62656e67 && code === 0x9f0);
  const prebase = (code: number): boolean => script === 0x74656c75 || script === 0x6b6e6461 ? false : script === 0x6f727961 ? code === 0xb47 : script === 0x74616d6c ? code >= 0xbc6 && code <= 0xbc8
    : code === block + 0x3f || script === 0x62656e67 && (code === 0x9c7 || code === 0x9c8);
  allocate(glyphs.length);
  const source = glyphs.slice(); glyphs.length = 0;
  const consonantForms = new Map<number, number>();
  for (let start = 0; start < source.length;) {
    if (step()) yield;
    const initial = script === 0x62656e67 && (start === 0 || !/[\p{Letter}\p{Mark}\p{Format}]/u.test(String.fromCodePoint(source[start - 1]!.indic!.code)));
    let end = start + 1, halant = source[start]!.indic!.code === halantCode;
    const first = source[start]!, initialCategory = category(first.indic!.code);
    let prefixEnd = start;
    if (ra(first.indic!.code) && source[start + 1]?.indic?.code === halantCode) {
      prefixEnd = start + 2;
      if (source[prefixEnd]?.joinControl) prefixEnd++;
    }
    const brokenPrefix = prefixEnd > start && category(source[prefixEnd]?.indic?.code ?? 0) === "Vowel_Dependent";
    let finalSigns = initialCategory === "Gemination_Mark" || initialCategory === "Bindu" || initialCategory === "Visarga" || initialCategory === "Cantillation_Mark";
    if ((initialCategory !== "Number" || script === 0x74616d6c) && initialCategory !== "Avagraha" && initialCategory !== "Modifying_Letter" && (initialCategory || baseCharacter(first))) {
      while (end < source.length) {
        if (step()) yield;
        const glyph = source[end]!, code = glyph.indic!.code, kind = category(code);
        if (baseCharacter(glyph)) {
          if (!halant || finalSigns) break;
          halant = false;
        } else if (code === halantCode) {
          if (finalSigns || halant) break;
          halant = true;
        } else if (glyph.joinControl || kind === "Nukta") {
          if (glyph.joinControl === 0x200c && halant && !brokenPrefix) { end++; break; }
        } else if (kind === "Vowel_Dependent" || kind === "Consonant_Medial") {
          if (finalSigns || halant && !brokenPrefix) break;
          halant = false;
        } else if (kind === "Gemination_Mark" || kind === "Bindu" || kind === "Visarga" || kind === "Cantillation_Mark") {
          finalSigns = true; halant = false;
        } else break;
        end++;
      }
    }
    allocate(end - start);
    const syllable = source.slice(start, end); start = end;
    if (brokenPrefix || !baseCharacter(first) && initialCategory && initialCategory !== "Number" && initialCategory !== "Avagraha" && initialCategory !== "Modifying_Letter") {
      const id = glyphId(0x25cc);
      if (id) { allocate(10); syllable.unshift({ id, x: 0, y: 0, advanceX: 0, advanceY: 0, indic: { code: 0x25cc } }); }
    }
    // Kannada Ra+halant+ZWJ suppresses reph while keeping the following
    // halant+consonant available for a subscript form.
    if (script === 0x6b6e6461 && syllable[0]?.indic?.code === 0xcb0
      && syllable[1]?.indic?.code === halantCode && syllable[2]?.joinControl === 0x200d) {
      [syllable[1], syllable[2]] = [syllable[2]!, syllable[1]!];
    }
    if (substitution) yield* substitution.apply(syllable, vertical, step, allocate, script, language, [0x63636d70, 0x6c6f636c]);
    let base = -1, seenBelow = false;
    let reph = ra(syllable[0]?.indic?.code) && syllable[1]?.indic?.code === halantCode
      && (script === 0x74656c75 ? syllable[2]?.joinControl === 0x200d : !syllable[2]?.joinControl)
      && syllable.length > 2 ? syllable[0] : undefined;
    const initialReph = reph;
    for (let i = syllable.length - 1; i >= 0; i--) {
      if (step()) yield;
      const glyph = syllable[i]!;
      // Halant+ZWJ ends the base search: preceding consonants stay half forms.
      if (glyph.joinControl === 0x200d && syllable[i - 1]?.indic?.code === halantCode) {
        if (base < 0 && !reph) base = syllable.length;
        break;
      }
      if (!baseCharacter(glyph) || glyph === reph) continue;
      base = i;
      if (!consonant(glyph) || i === 0 || syllable[i - 1]?.joinControl || !substitution) break;
      let forms = consonantForms.get(glyph.id);
      if (forms === undefined) {
        forms = 0;
        for (const [feature, flag] of [[0x626c7766, 1], [0x70737466, 2]] as const) {
          allocate(20);
          const probe: GlyphPosition[] = [{ id: glyphId(halantCode), x: 0, y: 0, advanceX: 0, advanceY: 0 }, { id: glyph.id, x: 0, y: 0, advanceX: 0, advanceY: 0 }];
          yield* substitution.apply(probe, vertical, step, allocate, script, language, [feature]);
          if (probe.length === 1) forms |= flag;
        }
        consonantForms.set(glyph.id, forms);
      }
      // A post-base consonant becomes the base when a below-base form follows.
      if (!(forms & 1) && (!(forms & 2) || seenBelow)) break;
      if (forms & 1) seenBelow = true;
    }
    if (base < 0) { base = 0; if (script !== 0x74656c75) reph = undefined; }
    if (syllable[base]?.indic) syllable[base]!.indic!.base = true;
    for (let i = 0; i < syllable.length; i++) {
      if (step()) yield;
      const glyph = syllable[i]!;
      // A trailing ZWJ requests a half form even without a following base.
      const requested = (!initialReph || reph !== undefined) && syllable[i + 1]?.indic?.code === halantCode && syllable[i + 2]?.joinControl === 0x200d;
      glyph.indic!.half = (i < base && glyph !== reph || requested) && syllable[i + 2]?.joinControl !== 0x200c;
    }
    // Pre-base vowels precede half forms, while an initial Ra+halant stays first.
    allocate(syllable.length);
    const matras: GlyphPosition[] = [], above: GlyphPosition[] = [], rest: GlyphPosition[] = [];
    for (const glyph of syllable) {
      if (step()) yield;
      const code = glyph.indic!.code;
      (prebase(code) ? matras : script === 0x74616d6c && code === 0xbc0
        || script === 0x6f727961 && (code === 0xb3f || code === 0xb56)
        || script === 0x74656c75 && category(code) === "Vowel_Dependent" && code !== 0xc43 && code !== 0xc44
        || script === 0x6b6e6461 && category(code) === "Vowel_Dependent" && ![0xcc3, 0xcc4, 0xcd5, 0xcd6].includes(code)
        ? above : rest).push(glyph);
    }
    // Tamil places successive left vowels nearest the start and above vowels
    // before right vowels, including in syllables with a dotted-circle base.
    if (script === 0x74616d6c) matras.reverse();
    const prefix = reph ? 2 : 0;
    syllable.length = 0;
    let placedAbove = false;
    for (let i = 0; i <= rest.length; i++) {
      if (step()) yield;
      if (i === prefix) for (const glyph of matras) { if (step()) yield; syllable.push(glyph); }
      // These Telugu, Kannada and Odia vowels belong after the base and nukta,
      // before subscript consonants and the remaining vowel components.
      if (!placedAbove && (script === 0x74656c75 || script === 0x6b6e6461 || script === 0x6f727961 ? i > 0 && (rest[i - 1]!.indic!.base || script === 0x6f727961 && category(rest[i - 1]!.indic!.code) === "Nukta")
          && (script !== 0x6f727961 || category(rest[i]?.indic?.code ?? 0) !== "Nukta")
        : i === rest.length || category(rest[i]!.indic!.code) === "Vowel_Dependent"
        || i === rest.length - 1 && rest[i]!.indic!.code === halantCode)) {
        for (const glyph of above) { if (step()) yield; syllable.push(glyph); }
        placedAbove = true;
      }
      if (i < rest.length) syllable.push(rest[i]!);
    }
    if (substitution) {
      for (const feature of [0x6e756b74, 0x616b686e, 0x72706866, 0x726b7266, 0x626c7766, 0x68616c66, ...(script === 0x62656e67 || script === 0x67757275 || script === 0x6f727961 ? [0x70737466] : []), 0x76617475, 0x636a6374]) {
        const before = reph?.id, components = reph?.ligatureComponents;
        const postbase = new Map<GlyphPosition, number>();
        let afterBase = false;
        if (feature === 0x70737466) for (const glyph of syllable) {
          if (step()) yield;
          if (afterBase) { allocate(2); postbase.set(glyph, glyph.id); }
          if (glyph.indic?.base) afterBase = true;
        }
        yield* substitution.apply(syllable, vertical, step, allocate, script, language, [feature],
          feature === 0x72706866 ? glyph => glyph === reph : feature === 0x68616c66 ? glyph => !!glyph.indic?.half : feature === 0x70737466 ? glyph => postbase.has(glyph) : undefined);
        if (feature === 0x70737466) for (const glyph of syllable) {
          if (step()) yield;
          if (postbase.has(glyph) && postbase.get(glyph) !== glyph.id) glyph.indic!.postbase = true;
        }
        if (feature === 0x72706866 && reph && (reph.id !== before || reph.ligatureComponents !== components)) reph.indic!.reph = true;
      }
    }
    if (script === 0x6f727961) {
      // Odia below vowels follow subscripts but precede post-base consonants.
      const below = (glyph: GlyphPosition): boolean => glyph.indic!.code >= 0xb41 && glyph.indic!.code <= 0xb44
        || glyph.indic!.code === 0xb62 || glyph.indic!.code === 0xb63;
      let postbase = false;
      const vowels: GlyphPosition[] = [], reordered: GlyphPosition[] = [];
      allocate(syllable.length * 2);
      for (const glyph of syllable) { if (step()) yield; if (below(glyph)) vowels.push(glyph); if (glyph.indic?.postbase) postbase = true; }
      if (postbase && vowels.length) {
        let placed = false;
        for (const glyph of syllable) {
          if (step()) yield;
          if (!placed && glyph.indic?.postbase) { reordered.push(...vowels); placed = true; }
          if (!below(glyph)) reordered.push(glyph);
        }
        syllable.length = 0;
        for (const glyph of reordered) { if (step()) yield; syllable.push(glyph); }
      }
    }
    // An unconsumed halant blocks a pre-base matra from crossing that consonant.
    base = -1;
    for (let i = 0; i < syllable.length; i++) { if (step()) yield; if (syllable[i]!.indic?.base) { base = i; break; } }
    let matraTarget = -1, rephTarget = -1;
    for (let i = 0; i < base; i++) {
      if (step()) yield;
      const glyph = syllable[i]!;
      if (glyph.indic!.code === halantCode && !glyph.indic!.ligated) {
        matraTarget = i;
        if (syllable[i + 1]?.joinControl) matraTarget++;
        if (rephTarget < 0) rephTarget = matraTarget;
      }
    }
    if (script === 0x6f727961 && rephTarget < 0 && base >= 0) {
      // Reph belongs after the main consonant and its above marks in Odia.
      rephTarget = base;
      while (rephTarget + 1 < syllable.length) {
        if (step()) yield;
        const code = syllable[rephTarget + 1]!.indic!.code;
        if (code !== 0xb3f && code !== 0xb56 && category(code) !== "Nukta") break;
        rephTarget++;
      }
    }
    const rephTargetGlyph = rephTarget >= 0 ? syllable[rephTarget] : undefined;
    if (matraTarget >= 0) {
      allocate(syllable.length);
      const reordered: GlyphPosition[] = [];
      for (let i = 0; i < syllable.length; i++) {
        if (step()) yield;
        const glyph = syllable[i]!;
        if (!prebase(glyph.indic!.code)) reordered.push(glyph);
        if (i === matraTarget) for (const matra of matras) { if (step()) yield; reordered.push(matra); }
      }
      syllable.length = 0;
      for (const glyph of reordered) { if (step()) yield; syllable.push(glyph); }
    }
    if (reph?.indic?.reph) {
      // Reph precedes final signs. Bengali also keeps it before post-base vowels.
      const targetGlyph = rephTargetGlyph;
      allocate(syllable.length);
      const reordered: GlyphPosition[] = []; let placed = false;
      for (const glyph of syllable) {
        if (step()) yield;
        if (glyph === reph) continue;
        const kind = category(glyph.indic!.code);
        if (!placed && !targetGlyph && (kind === "Gemination_Mark" || kind === "Bindu" || kind === "Visarga" || kind === "Cantillation_Mark" || script === 0x62656e67 && (glyph.indic!.postbase || glyph.indic!.code === 0x9be || glyph.indic!.code === 0x9d7))) { reordered.push(reph); placed = true; }
        reordered.push(glyph);
        if (glyph === targetGlyph) { reordered.push(reph); placed = true; }
      }
      if (!placed) reordered.push(reph);
      syllable.length = 0;
      for (const glyph of reordered) { if (step()) yield; syllable.push(glyph); }
    }
    if (initial && substitution) yield* substitution.apply(syllable, vertical, step, allocate, script, language, [0x696e6974], glyph => glyph === syllable[0] && prebase(glyph.indic!.code));
    for (const glyph of syllable) { if (step()) yield; allocate(1); glyphs.push(glyph); }
  }
  if (substitution) yield* substitution.apply(glyphs, vertical, step, allocate, script, language,
    [0x70726573, 0x61627673, 0x626c7773, 0x70737473, 0x68616c6e, 0x726c6967, ...(vertical ? [0x76657274, 0x76727432] : [0x63616c74, 0x72636c74, 0x6c696761, 0x636c6967])]);
}
