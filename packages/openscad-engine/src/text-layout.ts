import { indicBlocks } from "./text-indic.js";
import fontData from "./fonts.json" with { type: "json" };
import { OpenTypeFont } from "./opentype.js";
import type { Vec2 } from "./mesh.js";
import type { GlyphPosition } from "./gpos.js";
import { textLanguage } from "./font-language.js";
import { joinArabic } from "./text-joining.js";
import { normalizeText } from "./text-normalization.js";

const bundledFonts = new Map<(typeof fontData)[number], OpenTypeFont>();
const fontAliases: Readonly<Record<string, readonly string[]>> = {
  arial: ["liberationsans"], timesnewroman: ["liberationserif"], couriernew: ["liberationmono"],
  times: ["nimbusroman"], helvetica: ["nimbussans"], courier: ["nimbusmonops"],
  nimbusromanno9l: ["nimbusroman"], nimbussansl: ["nimbussans"], nimbusmonol: ["nimbusmonops"],
  mono: ["liberationmono"], bitstreamverasans: ["dejavusans"],
  arialnarrow: ["liberationsansnarrow"], century: ["c059"],
  "sans-serif": ["liberationsans"], sans: ["liberationsans"], serif: ["liberationserif"], monospace: ["liberationmono"]
};
// Generic classifications follow explicit families and their aliases. Their
// priority is independent of the order of unavailable names in a font pattern.
const genericFonts = [
  { family: "liberationserif", names: ["nanummyeongjo", "kochimincho", "freeserif", "simsun", "unbatang", "baekmukbatang"] },
  { family: "liberationsans", names: ["nanumgothic", "kochigothic", "freesans", "undotum", "baekmukdotum"] },
  { family: "liberationmono", names: ["nanumgothiccoding", "freemono", "nsimsun"] },
  { family: "liberationserif", names: ["bitstreamveraserif", "cambria", "constantia", "dejavuserif", "elephant", "garamond", "georgia", "luxiserif", "msserif", "palatinolinotype", "thorndaleamt", "thorndale", "times", "nimbusromanno9l", "nimbusroman"] },
  { family: "liberationsans", names: ["albanyamt", "albany", "arialunicodems", "britannic", "calibri", "candara", "centurygothic", "corbel", "dejavusans", "haettenschweiler", "mssansserif", "luxisans", "tahoma", "trebuchetms", "twentiethcentury", "verdana", "helvetica", "helveticaltstd", "nimbussansl", "nimbussans", "bitstreamverasans"] },
  { family: "liberationmono", names: ["andalemono", "bitstreamverasansmono", "consolas", "cumberlandamt", "cumberland", "dejavusansmono", "fixedsys", "inconsolata", "luximono", "terminal", "courier", "courierstd", "nimbusmonol", "nimbusmono", "nimbusmonops", "cousine"] }
];
const spacingMarkCharacter = /^\p{Spacing_Mark}$/u;
const markCharacter = /^\p{Mark}$/u;
const graphemes = new Intl.Segmenter("und", { granularity: "grapheme" });
const fontWeights: Readonly<Record<string, number>> = {
  thin: 0, extralight: 40, ultralight: 40, light: 50, demilight: 55, semilight: 55,
  book: 75, regular: 80, normal: 80, medium: 100, demibold: 180, semibold: 180,
  bold: 200, extrabold: 205, ultrabold: 205, black: 210, heavy: 210
};
const fontWidths: Readonly<Record<string, number>> = {
  ultracondensed: 50, extracondensed: 63, condensed: 75, semicondensed: 87,
  normal: 100, semiexpanded: 113, expanded: 125, extraexpanded: 150, ultraexpanded: 200
};
// OpenType weight coordinates and Fontconfig pattern weights use different scales.
const weightClasses = [[100, 0], [200, 40], [300, 50], [350, 55], [380, 75], [400, 80], [500, 100], [600, 180], [700, 200], [800, 205], [900, 210], [1000, 215]] as const;

export interface TextParameters {
  text: string;
  size: number;
  spacing: number;
  halign: string;
  valign: string;
  direction: string;
  font: string;
  script: string;
  language: string;
}

export function* selectTextFont(name: string, fonts: readonly OpenTypeFont[], step: () => boolean): Generator<void, OpenTypeFont> {
  const families: string[] = [];
  let candidate = "", sizes = false, at = 0;
  for (; at < name.length; at++) {
    if (step()) yield;
    const character = name[at]!;
    if (character === "\\") {
      const escaped = name[++at] ?? "";
      if (!sizes) candidate += escaped;
    } else if (character === ":") { at++; break; }
    else if (!sizes && (character === "," || character === "-")) {
      families.push(candidate); candidate = "";
      // A hyphen starts the pattern's size list; text(size=...) owns model size.
      sizes = character === "-";
    } else if (!sizes) candidate += character;
  }
  if (!sizes) families.push(candidate);
  const attributes = name.slice(at).toLowerCase().split(":").map(part => part.trim());
  const available = new Set([...fonts.flatMap(font => font.families), ...fontData.map(font => font.family)]
    .map(family => family.toLowerCase().replaceAll(" ", "")));
  const requested = families.map(family => family.toLowerCase().replaceAll(" ", ""));
  const family = requested.flatMap(candidate => [candidate, ...(fontAliases[candidate] ?? [])]).find(candidate => available.has(candidate))
    ?? genericFonts.find(group => requested.some(candidate => group.names.includes(candidate)))?.family ?? "liberationsans";
  let styles: string[] | undefined, weight: string | undefined, slant: string | undefined, width: string | undefined;
  for (const attribute of attributes) {
    const [key = "", value] = attribute.split("=").map(part => part.trim());
    if (key === "style") styles ??= value?.split(",").map(style => style.trim());
    else if (key === "weight") weight ??= value;
    else if (key === "slant") slant ??= value;
    else if (key === "width") width ??= value;
    else if (Object.hasOwn(fontWeights, key)) weight ??= key;
    else if (["roman", "italic", "oblique"].includes(key)) slant ??= key;
    else if (Object.hasOwn(fontWidths, key)) width ??= key;
  }
  const bold = ["demibold", "semibold", "bold", "extrabold", "ultrabold", "black", "heavy"].includes(weight ?? "") || Number(weight) >= 140;
  const italic = slant === "italic" || slant === "oblique" || Number(slant) >= 50;
  const fallbackStyle = bold ? italic ? "bold italic" : "bold" : italic ? "italic" : "regular";
  // Book and Roman denote regular faces; Oblique denotes italic faces.
  const alternateStyle = fallbackStyle.replace("regular", "book").replace("italic", "oblique");
  const supplied = fonts.filter(font => font.families.some(name => name.toLowerCase().replaceAll(" ", "") === family));
  let bundled = fontData.filter(font => font.family.toLowerCase().replaceAll(" ", "") === family);
  if (!bundled.length) bundled = fontData.filter(font => font.family === "Liberation Sans");
  const candidates = supplied.length ? supplied : bundled;
  const style = styles?.find(style => candidates.some(font => font.style.toLowerCase() === style
    || font instanceof OpenTypeFont && font.instances.some(face => face.style === style)));
  const selected = candidates.find(font => font.style.toLowerCase() === style || style !== undefined && font instanceof OpenTypeFont && font.instances.some(face => face.style === style))
    ?? candidates.find(font => font.style.toLowerCase() === fallbackStyle || font instanceof OpenTypeFont && font.instances.some(face => face.style === fallbackStyle))
    ?? candidates.find(font => font.style.toLowerCase() === alternateStyle || font instanceof OpenTypeFont && font.instances.some(face => face.style === alternateStyle))
    ?? candidates.find(font => fallbackStyle === "regular" && font.style.toLowerCase() === "roman") ?? candidates[0]!;
  if (selected instanceof OpenTypeFont) {
    let instance = selected.instance;
    if (selected.instances.length) {
      const targetWeight = fontWeights[weight ?? "regular"] ?? (Number.isFinite(Number(weight)) ? Number(weight) : 80);
      const targetWidth = fontWidths[width ?? "normal"] ?? (Number.isFinite(Number(width)) ? Number(width) : 100);
      const targetSlant = slant === "italic" ? 100 : slant === "oblique" ? 110 : Number.isFinite(Number(slant)) ? Number(slant) : 0;
      let bestSlant = Infinity, bestWeight = Infinity, bestWidth = Infinity;
      for (const face of selected.instances) {
        if (step()) yield;
        if (style !== undefined && face.style !== style) continue;
        let weight = face.weight < 100 ? 0 : 215;
        for (let i = 1; i < weightClasses.length; i++) {
          const [upper, mapped] = weightClasses[i]!, [lower, previous] = weightClasses[i - 1]!;
          if (face.weight < lower || face.weight > upper) continue;
          weight = previous + (mapped - previous) * (face.weight - lower) / (upper - lower); break;
        }
        const slantDistance = Math.abs(face.slant - targetSlant), weightDistance = Math.abs(weight - targetWeight), widthDistance = Math.abs(face.width - targetWidth);
        if (slantDistance < bestSlant || slantDistance === bestSlant && (weightDistance < bestWeight || weightDistance === bestWeight && widthDistance < bestWidth)) {
          instance = face.index; bestSlant = slantDistance; bestWeight = weightDistance; bestWidth = widthDistance;
        }
      }
    }
    return instance !== selected.instance ? new OpenTypeFont(selected.bytes, instance) : selected;
  }
  let font = bundledFonts.get(selected);
  if (!font) {
    font = new OpenTypeFont(Uint8Array.from(atob(selected.base64), character => character.charCodeAt(0)));
    bundledFonts.set(selected, font);
  }
  return font;
}

export interface TextLayout {
  glyphs: { id: number; x: number; y: number }[];
  position: Vec2;
  size: Vec2;
  offset: Vec2;
  advance: Vec2;
  ascent: number;
  descent: number;
}

/** Metrics and outlines share placement, but retain their distinct coordinate grids. */
export function* layoutText(parameters: TextParameters, font: OpenTypeFont, step: () => boolean, allocate: (count: number) => void): Generator<void, TextLayout> {
  const result: TextLayout = { glyphs: [], position: [0, 0], size: [0, 0], offset: [0, 0], advance: [0, 0], ascent: 0, descent: 0 };
  const scale = parameters.size;
  if (!parameters.text || !Number.isFinite(scale) || scale === 0) return result;
  allocate(parameters.text.length);
  let characters = [...parameters.text];
  const [script, language] = yield* textLanguage(characters, parameters.script, parameters.language, step);
  const vertical = parameters.direction === "ttb" || parameters.direction === "btt";
  const rightToLeft = !vertical && (script === 0x61726162 || script === 0x68656272);
  if ((parameters.direction === "rtl") !== rightToLeft || parameters.direction === "btt") {
    const clusters: string[] = [];
    if (rightToLeft || script in indicBlocks || script === 0x74686169 || script === 0x6c616f20) for (const character of characters) {
      if (step()) yield; allocate(1);
      if ((markCharacter.test(character) || character === "\u200d") && clusters.length) clusters[clusters.length - 1] += character;
      else clusters.push(character);
    }
    else for (const { segment } of graphemes.segment(characters.join(""))) { if (step()) yield; allocate(1); clusters.push(segment); }
    characters.length = 0;
    for (let i = clusters.length - 1; i >= 0; i--) for (const character of clusters[i]!) { if (step()) yield; characters.push(character); }
  }
  characters = yield* normalizeText(characters.join(""), font, step, allocate);
  if (script === 0x6f727961) {
    // Odia AI, O and AU contain separately positioned vowel components.
    const split: string[] = [];
    allocate(characters.length);
    for (const character of characters) {
      if (step()) yield;
      if (character === "\u0b48" || character === "\u0b4b" || character === "\u0b4c") {
        allocate(1); split.push("\u0b47", character === "\u0b48" ? "\u0b56" : character === "\u0b4b" ? "\u0b3e" : "\u0b57");
      } else split.push(character);
    }
    characters = split;
  }
  if (script === 0x6b6e6461) {
    // Kannada vowel components occupy separate positions around subscripts.
    const split: string[] = [];
    allocate(characters.length);
    for (const character of characters) {
      if (step()) yield;
      const pieces = character === "\u0cc0" ? ["\u0cbf", "\u0cd5"]
        : character === "\u0cc7" ? ["\u0cc6", "\u0cd5"]
        : character === "\u0cc8" ? ["\u0cc6", "\u0cd6"]
        : character === "\u0cca" ? ["\u0cc6", "\u0cc2"]
        : character === "\u0ccb" ? ["\u0cc6", "\u0cc2", "\u0cd5"] : [character];
      allocate(pieces.length - 1); split.push(...pieces);
    }
    characters = split;
  }
  if (script === 0x74656c75) {
    // Telugu AI combines an above-base vowel with its length mark.
    const split: string[] = [];
    allocate(characters.length);
    for (const character of characters) {
      if (step()) yield;
      if (character === "\u0c48") { allocate(1); split.push("\u0c46", "\u0c56"); }
      else split.push(character);
    }
    characters = split;
  }
  if (script === 0x74616d6c) {
    // Tamil O, OO and AU surround their base with separate vowel components.
    const split: string[] = [];
    allocate(characters.length);
    for (const character of characters) {
      if (step()) yield;
      if (character === "\u0bca" || character === "\u0bcb" || character === "\u0bcc") {
        allocate(1); split.push(character === "\u0bcb" ? "\u0bc7" : "\u0bc6", character === "\u0bcc" ? "\u0bd7" : "\u0bbe");
      } else split.push(character);
    }
    characters = split;
  }
  if (script === 0x62656e67) {
    // Bengali O and AU have both pre-base and post-base vowel components.
    const split: string[] = [];
    allocate(characters.length);
    for (const character of characters) {
      if (step()) yield;
      if (character === "\u09cb" || character === "\u09cc") {
        allocate(1); split.push("\u09c7", character === "\u09cb" ? "\u09be" : "\u09d7");
      } else split.push(character);
    }
    characters = split;
  }
  if (script === 0x74686169 || script === 0x6c616f20) {
    // Split Sara Am before font substitutions, placing its Nikhahit before
    // the preceding Thai or Lao marks so tone forms and anchors see their base.
    const block = script === 0x74686169 ? 0x0e00 : 0x0e80;
    const saraAm = String.fromCodePoint(block + 0x33), nikhahit = String.fromCodePoint(block + 0x4d);
    const decomposed: string[] = [];
    allocate(characters.length);
    for (const character of characters) {
      if (step()) yield;
      if (character !== saraAm) { decomposed.push(character); continue; }
      allocate(2);
      let at = decomposed.length;
      decomposed.push(nikhahit);
      while (at > 0 && decomposed[at - 1]!.codePointAt(0)! >= block + 0x31 && decomposed[at - 1]!.codePointAt(0)! <= block + 0x4e && markCharacter.test(decomposed[at - 1]!)) {
        if (step()) yield;
        decomposed[at] = decomposed[at - 1]!;
        at--;
      }
      decomposed[at] = nikhahit;
      decomposed.push(String.fromCodePoint(block + 0x32));
    }
    characters = decomposed;
  }
  // The shaping scale rounds 100/72 to its integer grid before glyph scaling.
  const metricUnit = 1.38889 / font.unitsPerEm;
  const metric = (value: number): number => Math.round(value * metricUnit * 100000) / 100000;
  allocate(characters.length * 8);
  const positioned: GlyphPosition[] = [];
  for (const character of characters) {
    if (step()) yield;
    const code = character.codePointAt(0)!, id = font.glyphId(code);
    const glyph: GlyphPosition = { id, x: 0, y: 0, advanceX: 0, advanceY: 0 };
    if (script in indicBlocks) { allocate(3); glyph.indic = { code, spacing: spacingMarkCharacter.test(character) }; }
    // Missing glyphs have no font mark class; retain the character's semantics.
    if (!id && markCharacter.test(character)) glyph.mark = true;
    if (code === 0x200c || code === 0x200d) glyph.joinControl = code;
    positioned.push(glyph);
  }
  if (rightToLeft && script === 0x61726162) yield* joinArabic(characters, positioned, step);
  yield* font.position(positioned, step, allocate, vertical, script, language, rightToLeft);
  let advance = 0, crossAdvance = 0, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let ascent = -Infinity, descent = Infinity;
  for (const placement of positioned) {
    if (step()) yield;
    if (placement.joinControl) continue;
    const id = placement.id;
    const verticalMetrics = vertical ? yield* font.verticalMetrics(id, step, allocate) : undefined;
    const bounds = yield* font.inkBounds(id, step, allocate);
    const x = (verticalMetrics ? crossAdvance - verticalMetrics.originX / 100000 : advance) + metric(placement.x);
    const y = (verticalMetrics ? -advance - verticalMetrics.originY / 100000 : crossAdvance) + metric(placement.y);
    result.glyphs.push({ id, x, y });
    if (bounds) {
      const [left, bottom, right, top] = bounds;
      minX = Math.min(minX, x + left); minY = Math.min(minY, y + bottom);
      maxX = Math.max(maxX, x + right); maxY = Math.max(maxY, y + top);
      ascent = Math.max(ascent, top); descent = Math.min(descent, bottom);
    }
    advance += (verticalMetrics ? (placement.mark && !placement.indic ? 0 : verticalMetrics.advance / 100000) - metric(placement.advanceY) : metric(placement.advance!) + metric(placement.advanceX)) * parameters.spacing;
    crossAdvance += metric(verticalMetrics ? placement.advanceX : placement.advanceY) * parameters.spacing;
  }
  result.advance = vertical ? [crossAdvance * scale, -advance * scale] : [advance * scale, crossAdvance * scale];
  const visible = minX !== Infinity;
  if (!visible) return result;
  const dx = vertical
    ? parameters.halign === "left" ? -minX : parameters.halign === "right" ? -maxX : 0
    : parameters.halign === "center" ? -advance / 2 : parameters.halign === "right" ? -advance : 0;
  const dy = vertical
    ? parameters.valign === "center" ? advance / 2 : parameters.valign === "bottom" ? advance : 0
    : parameters.valign === "center" ? -(ascent + descent) / 2 : parameters.valign === "top" ? -ascent : parameters.valign === "bottom" ? -descent : 0;
  result.offset = [dx * scale, dy * scale];
  result.position = [(minX + dx) * scale, (minY + dy) * scale]; result.size = [(maxX - minX) * scale, (maxY - minY) * scale];
  result.ascent = ascent * scale; result.descent = descent * scale;
  for (const glyph of result.glyphs) { if (step()) yield; glyph.x *= scale; glyph.y *= scale; }
  return result;
}
