import { decodeFontBytes } from "./font-bytes.js";
import { fontTables } from "#font-tables";
import type { ParsedTrueTypeFont, PdfPathSegment } from "@poe-code/pdf-ast";
import fontkit from "@pdf-lib/fontkit";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { docxEmbeddedFont } from "./docx-pdf-font.js";
import type { DocxFontFamily } from "./docx-run-font.js";

// Only the bundled faces enter this cache; document text cannot grow it.
const heights = new Map<string | ParsedTrueTypeFont, {font: ReturnType<typeof fontkit.create>; height: number; ascent: number; leading: number; strikeSize: number; strikePosition: number}>();
function metrics(bold: boolean, italic: boolean, family: DocxFontFamily, resolved?: ParsedTrueTypeFont) {
  const style = bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular";
  if (family === "Noto Sans" || family === "DejaVu Sans" || family === "DejaVu Sans Mono" || family === "OpenSymbol" || family === "Symbol" || family === "Wingdings") resolved ??= docxEmbeddedFont(style, family);
  const key = resolved ?? `${family}:${style}`;
  let height = heights.get(key);
  if (height === undefined) {
    const bytes = resolved?.bytes ?? readZipArchiveEntries(decodeFontBytes((family === "NotoSerif" ? fontTables.docxNotoSerifFontData : family === "Times-Roman" || family === "Times New Roman" ? fontTables.calcSerifFontData : family === "Courier" ? fontTables.calcMonoFontData : family === "Caladea" ? fontTables.docxCaladeaFontData : family === "Carlito" ? fontTables.pptxCarlitoFontData : fontTables.calcFontData)[style].zip)).get("font.ttf")!;
    const font = fontkit.create(bytes);
    const {yStrikeoutSize: strikeSize, yStrikeoutPosition: strikePosition} = font["OS/2"] as typeof font["OS/2"] & {yStrikeoutSize: number; yStrikeoutPosition: number};
    height = {font, strikeSize: strikeSize / font.unitsPerEm, strikePosition: strikePosition / font.unitsPerEm, height: (font.ascent - font.descent + font.lineGap) / font.unitsPerEm, ascent: font.ascent / font.unitsPerEm, leading: font.lineGap / font.unitsPerEm};
    heights.set(key, height);
  }
  return height;
}

/** Writer's MSO1 reference device uses 8640 dpi (six pixels per twip).
 * Map the combined device ascent/descent and external leading separately to
 * twips, as OutputDevice::GetFontMetric does, before adding the line height.
 * Without AddExternalLeading, Writer uses GuessLeading (zero on WASM). */
export function docxFontHeight(size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica", resolved?: ParsedTrueTypeFont, addExternalLeading = true): number {
  const {font} = metrics(bold, italic, family, resolved);
  const scale = Math.round(size * 120) / font.unitsPerEm;
  const ascent = Math.round(font.ascent * scale), descent = Math.round(-font.descent * scale);
  return (Math.round((ascent + descent) / 6) + (addExternalLeading ? Math.round(Math.round(font.lineGap * scale) / 6) : 0)) / 20;
}
/** Writer's editable ODT export uses the default device's ascent and descent
 * rounded separately to twips, without external leading (AttrSetToLineHeight). */
export function odtExportFontHeight(size: number, bold = false, italic = false, family: DocxFontFamily = "Times-Roman"): number {
  const {font} = metrics(bold, italic, family);
  const scale = Math.round(size * 20) / font.unitsPerEm;
  return Math.round(font.ascent * scale) + Math.round(-font.descent * scale);
}
/** Full font bounds used to keep neighboring chart labels from touching. */
export function docxFontBoundingHeight(size: number, bold: boolean, italic: boolean, family: DocxFontFamily): number {
  const {font} = metrics(bold, italic, family);
  return size * (font.bbox.maxY - font.bbox.minY) / font.unitsPerEm;
}
/** DrawingML text boxes use device-rounded ascent/descent without external
 * leading. LibreOffice's Carlito has the typo metrics in hhea; our bundled
 * Google face keeps those same metrics in OS/2 instead. */
export function pptxFontLineHeight(size: number, bold: boolean, italic: boolean, family: DocxFontFamily): number {
  const {font} = metrics(bold, italic, family);
  const typo = font["OS/2"] as typeof font["OS/2"] & {fsSelection: {useTypoMetrics: boolean}; typoAscender: number; typoDescender: number};
  const useTypo = family === "Carlito" || typo.fsSelection.useTypoMetrics;
  const ascent = useTypo ? typo.typoAscender : font.ascent;
  const descent = useTypo ? -typo.typoDescender : -font.descent;
  const scale = Math.round(size * 96 / 72) / font.unitsPerEm;
  return (Math.round(ascent * scale) + Math.round(descent * scale)) * 72 / 96;
}
/** Impress rounds the font size and metrics on its 600 dpi reference device.
 * Map ascent and descent separately to integer hundredths of a millimetre
 * before combining line maxima, as OutputDevice::GetFontMetric does. The
 * text portion also retains the independently mapped total device height. */
export function odpFontMetrics(size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica") {
  const {font} = metrics(bold, italic, family);
  const scale = Math.round(size * 600 / 72) / font.unitsPerEm;
  const ascent = Math.round(font.ascent * scale), descent = Math.round(-font.descent * scale);
  return {ascent: Math.round(ascent * 2540 / 600) * 72 / 2540,
    descent: Math.round(descent * 2540 / 600) * 72 / 2540,
    height: Math.round((ascent + descent) * 2540 / 600) * 72 / 2540};
}

export function docxFontAscent(size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica"): number {
  return size * metrics(bold, italic, family).ascent;
}

export function docxFontDescent(size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica", resolved?: ParsedTrueTypeFont): number {
  const font = metrics(bold, italic, family, resolved);
  return size * (font.height - font.ascent - font.leading);
}

/** Writer places paragraph baselines below ascent plus external leading.
 * Round on the MSO1 device before mapping each metric to integer twips. */
export function docxParagraphAscent(size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica", resolved?: ParsedTrueTypeFont, addExternalLeading = true): number {
  const {font} = metrics(bold, italic, family, resolved);
  // LibreOffice's Carlito carries these metrics in hhea; the bundled Google
  // face keeps them in OS/2. Select by the actual face, including fallback.
  const typo = font["OS/2"] as typeof font["OS/2"] & {typoAscender: number; typoLineGap: number};
  const ascent = font.familyName === "Carlito" ? typo.typoAscender : font.ascent;
  const leading = font.familyName === "Carlito" ? typo.typoLineGap : font.lineGap;
  const scale = Math.round(size * 120) / font.unitsPerEm;
  return (Math.round(Math.round(ascent * scale) / 6) + (addExternalLeading ? Math.round(Math.round(leading * scale) / 6) : 0)) / 20;
}

/** Writer paints the portion's font band, including leading above the baseline.
 * Metrics round separately to twips; the inclusive rectangle ends one twip
 * before the next line's edge (SwTextPaintInfo::CalcRect / SwRect::SVRect). */
export function docxHighlightMetrics(size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica", resolved?: ParsedTrueTypeFont) {
  const font = metrics(bold, italic, family, resolved);
  return {
    ascent: (Math.round(size * font.ascent * 20) + Math.round(size * font.leading * 20)) / 20,
    descent: (Math.round(-size * font.font.descent / font.font.unitsPerEm * 20) - 1) / 20
  };
}

/** Writer's 720 dpi double-strike geometry, using the selected face. Liberation
 * uses descent-derived lines; other faces use OpenType strike metrics. The PDF
 * exporter centers integer-width strokes and advances the second by its width. */
export function docxDoubleStrike(size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica", resolved?: ParsedTrueTypeFont) {
  const {font, strikeSize, strikePosition} = metrics(bold, italic, family, resolved);
  const scale = size * 10 / font.unitsPerEm;
  let width: number, first: number, second: number;
  if (font.familyName && ["Liberation Sans", "Liberation Serif", "Liberation Mono"].includes(font.familyName)) {
    const ascent = Math.round(font.ascent * scale), descent = Math.round(-font.descent * scale);
    const boundedDescent = Math.min(descent || Math.max(1, Math.trunc(ascent / 10)), Math.trunc(ascent / 3));
    width = Math.max(1, Math.trunc((boundedDescent * 16 + 50) / 100));
    const gap = Math.max(width, 1 + Math.trunc(720 / 150));
    const internalLeading = ascent + descent - Math.round(size * 10);
    first = -Math.trunc((ascent - internalLeading) / 3) - Math.max(1, Math.trunc(gap / 2)) - width;
    second = first + gap + width;
  } else {
    const thickness = strikeSize * (size * 10);
    width = Math.ceil(thickness * 2 / 3);
    first = -Math.round(strikePosition * (size * 10) + thickness / 2);
    second = first + width * 2;
  }
  const center = Math.trunc(width / 2);
  return {width: width / 10, offsets: [-(first + center) / 10, -(second + center + width) / 10]};
}

/** Writer's PDF1 reference device uses 720dpi (one tenth of a point).
 * LibreOffice ignores the Liberation faces' post underline metrics (Common.xcs,
 * FontsDontUseUnderlineMetrics), deriving their line from ascent/descent instead.
 * Other faces use post's top edge plus half the rounded stroke width. Heavy
 * strokes use the unrounded descent or post thickness before device rounding. */
export function docxSingleUnderline(size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica", resolved?: ParsedTrueTypeFont, heavy = false) {
  const {font} = metrics(bold, italic, family, resolved);
  const scale = size * 10 / font.unitsPerEm;
  let width: number, offset: number;
  if (["Liberation Sans", "Liberation Serif", "Liberation Mono"].includes(font.familyName ?? "")) {
    const ascent = Math.round(font.ascent * scale), descent = Math.round(-font.descent * scale);
    let depth = descent > 0 ? descent : Math.max(1, Math.floor(ascent / 10));
    if (3 * depth > ascent) depth = Math.floor(ascent / 3);
    width = Math.max(1, Math.round(depth / 4));
    if (heavy) {
      const heavyWidth = Math.round(depth / 2);
      width = heavyWidth === width ? heavyWidth + 1 : heavyWidth;
    }
    offset = Math.floor(descent / 2) + 1;
    if (heavy) offset += Math.floor(width / 2) - Math.max(1, Math.floor(width / 2));
  } else {
    const thickness = font.underlineThickness * scale;
    width = Math.ceil(thickness * (heavy ? 2 : 1));
    offset = Math.ceil(-font.underlinePosition * scale - (heavy ? thickness / 2 : 0)) + Math.floor(width / 2);
  }
  return {width: width / 10, offset: offset / 10};
}

/** Writer places a single overline inside the font's internal leading band. */
export function docxSingleOverline(size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica", resolved?: ParsedTrueTypeFont, heavy = false) {
  const {font} = metrics(bold, italic, family, resolved);
  const scale = size * 10 / font.unitsPerEm;
  const ascent = Math.round(font.ascent * scale), descent = Math.round(-font.descent * scale);
  const leading = ascent + descent - Math.round(size * 10);
  const band = leading > 0 ? leading : Math.max(1, Math.trunc(ascent * 15 / 100));
  const {width} = docxSingleUnderline(size, bold, italic, family, resolved, heavy);
  // PDF strokes are centered on the top-edge metric, in integer 720dpi units.
  return {width, offset: (ascent - Math.trunc((band - width * 10 + 1) / 2) - Math.trunc(width * 10 / 2)) / 10};
}

/** Writer centers two overline strokes in the internal leading band, then
 * the PDF exporter advances the second stroke by its own width. */
export function docxDoubleOverline(size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica", resolved?: ParsedTrueTypeFont) {
  const {font} = metrics(bold, italic, family, resolved);
  const scale = size * 10 / font.unitsPerEm;
  const ascent = Math.round(font.ascent * scale), descent = Math.round(-font.descent * scale);
  const leading = ascent + descent - Math.round(size * 10);
  const band = leading > 0 ? leading : Math.max(1, Math.trunc(ascent * 15 / 100));
  const {width} = docxDoubleUnderline(size, bold, italic, family, resolved);
  const stroke = Math.round(width * 10), center = Math.trunc(stroke / 2);
  return {width, offsets: [(ascent - Math.trunc((band - 3 * stroke + 1) / 2) - center) / 10,
    (ascent - Math.trunc((band + stroke + 1) / 2) - center - stroke) / 10]};
}

/** Writer reduces in integer twips; the WASM PDF rounds size/ascent to tenths and leading to twips. */
export function rtfSuperscript(size: number, bold: boolean, italic: boolean, family: DocxFontFamily, scale = 58) {
  const font = metrics(bold, italic, family);
  // The substituted symbol face is selected at the PDF device's tenth-point size.
  const reduced = family === "OpenSymbol" ? Math.round(size * scale / 10) / 10 : Math.floor(size * 20 * scale / 100) / 20;
  return {
    size: Math.round(reduced * 10) / 10,
    baselineRise: (Math.round(size * font.ascent * 10) - Math.round(reduced * font.ascent * 10)) / 10
      + (Math.round(size * font.leading * 20) - Math.round(reduced * font.leading * 20)) / 20
  };
}

/** Writer rounds subscript size and font descents to tenths of a point. */
export function rtfSubscript(size: number, bold: boolean, italic: boolean, family: DocxFontFamily) {
  const font = metrics(bold, italic, family);
  const reduced = Math.round(size * 0.58 * 10) / 10;
  // LibreOffice's Carlito keeps its Writer descent in hhea; the bundled
  // Google face carries it in OS/2. Leave the global metrics unchanged.
  const typo = font.font["OS/2"] as typeof font.font["OS/2"] & {typoDescender: number};
  const descent = font.font.familyName === "Carlito" ? -typo.typoDescender / font.font.unitsPerEm : font.height - font.ascent - font.leading;
  return {size: reduced, baselineRise: (Math.round(reduced * descent * 10) - Math.round(size * descent * 10)) / 10};
}

/** Writer imports direct half-point positions as rounded percentages without
 * shrinking the font. Layout uses MSO1 metrics; PDF1 paint metrics round ascent
 * and descent to tenths and leading to twips before applying the percentage. */
export function docxPosition(position: number, size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica") {
  const percent = Math.sign(position) * Math.min(13999, Math.round(Math.abs(position) * 50 / size));
  const font = metrics(bold, italic, family);
  const paintHeight = 2 * (Math.round(size * font.ascent * 10) + Math.round(-size * font.font.descent / font.font.unitsPerEm * 10))
    + Math.round(size * font.leading * 20);
  const height = Math.round(docxFontHeight(size, bold, italic, family) * 20);
  const rise = Math.trunc(height * percent / 100);
  const ascent = Math.round(docxParagraphAscent(size, bold, italic, family) * 20);
  return {baselineRise: Math.trunc(paintHeight * percent / 100) / 20,
    ascent: (ascent + Math.max(0, rise)) / 20, descent: (height - ascent + Math.max(0, -rise)) / 20};
}

/** Word's automatic scripts compare original and reduced font metrics, including emphasis. */
export function docxScript(size: number, alignment: "superscript" | "subscript" | undefined, bold = false, italic = false, family: DocxFontFamily = "Helvetica", emphasis = 0) {
  if (!alignment) return {size, layoutSize: size, baselineRise: 0};
  const script = alignment === "subscript" ? rtfSubscript(size, bold, italic, family) : rtfSuperscript(size, bold, italic, family);
  const layoutSize = Math.floor(size * 20 * 58 / 100) / 20;
  if (alignment === "superscript" && family !== "OpenSymbol") {
    // PDF1 measures ascent at the painted size. MSO1 measures external leading
    // at the layout size, rounding on its 8640dpi device before mapping to twips.
    const selected = metrics(bold, italic, family);
    // LibreOffice's Carlito stores Writer ascent/leading in hhea; our bundled
    // faces carry them in OS/2. Qualify the selected face, keeping generic metrics.
    const typo = selected.font["OS/2"] as typeof selected.font["OS/2"] & {typoAscender: number; typoLineGap: number};
    const ascent = selected.font.familyName === "Carlito" ? typo.typoAscender / selected.font.unitsPerEm : selected.ascent;
    const leading = selected.font.familyName === "Carlito" ? typo.typoLineGap / selected.font.unitsPerEm : selected.leading;
    const originalLeading = Math.round(Math.round(Math.round(size * 120) * leading) / 6);
    const reducedLeading = Math.round(Math.round(Math.round(layoutSize * 120) * leading) / 6);
    script.baselineRise = (Math.round(size * ascent * 10) - Math.round(script.size * ascent * 10)) / 10
      + (originalLeading - reducedLeading) / 20;
  }
  if (emphasis && (alignment === "subscript" ? emphasis === 4 || emphasis === 6 || emphasis === 8 || emphasis === 9 : emphasis !== 4 && emphasis !== 6 && emphasis !== 8 && emphasis !== 9)) {
    const {font} = metrics(bold, italic, family);
    // CalcEsc uses the PDF1 device's integer emphasis band at both sizes.
    const band = (points: number) => Math.max(1, Math.trunc((Math.round(points * 10 * font.ascent / font.unitsPerEm)
      + Math.round(points * 10 * -font.descent / font.unitsPerEm)) / 4)) / 10;
    script.baselineRise += (band(size) - band(script.size)) * (alignment === "subscript" ? -1 : 1);
  }
  // SwSubFont::SetProportion scales integer twips before SwFntObj::GetTextSize.
  // PDF1 rounds the painted size separately; retain the layout font height.
  return {...script, layoutSize};
}

/** Single strike position and thickness from the selected face's OS/2 metrics. */
export function docxFontStrike(size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica", resolved?: ParsedTrueTypeFont, heavy = false) {
  const font = metrics(bold, italic, family, resolved);
  return {width: heavy ? docxSingleStrike(size, bold, italic, family, resolved, true).width : size * font.strikeSize, offset: size * font.strikePosition};
}

/** Writer's PDF1 device rounds font metrics to 720dpi (tenths of a point).
 * Common.xcs excludes Liberation faces from OS/2 decoration metrics; their
 * strike uses ascent/descent instead (fontmetric.cxx:ImplInitTextLineSize).
 * PDF strokes are centered, so remove half the integer-pixel line height. */
export function docxSingleStrike(size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica", resolved?: ParsedTrueTypeFont, heavy = false) {
  const face = metrics(bold, italic, family, resolved), height = Math.round(size * 10);
  const scale = height / face.font.unitsPerEm;
  let width: number, offset: number;
  if (["Liberation Sans", "Liberation Serif", "Liberation Mono"].includes(face.font.familyName ?? "")) {
    const ascent = Math.round(face.font.ascent * scale), descent = Math.round(-face.font.descent * scale);
    let depth = descent > 0 ? descent : Math.max(1, Math.floor(ascent / 10));
    if (3 * depth > ascent) depth = Math.floor(ascent / 3);
    width = Math.max(1, Math.round(depth / 4));
    if (heavy) {
      const heavyWidth = Math.round(depth / 2);
      width = heavyWidth === width ? heavyWidth + 1 : heavyWidth;
    }
    // ascent - internalLeading = height - descent; the half-width terms cancel.
    offset = Math.floor((height - descent) / 3);
  } else {
    width = Math.ceil(height * face.strikeSize * (heavy ? 2 : 1));
    offset = Math.floor(height * face.strikePosition) - Math.floor(width / 2);
  }
  return {width: width / 10, offset: offset / 10};
}

/** Ink height, excluding the font ascent reserved for taller glyphs. */
export function docxFontInkAscent(text: string, size: number, italic: boolean, family: DocxFontFamily): number {
  const {font} = metrics(false, italic, family);
  let top = 0;
  for (const character of text) top = Math.max(top, font.glyphForCodePoint(character.codePointAt(0)!).bbox.maxY);
  return top * size / font.unitsPerEm;
}

/** Writer fits the glyph ink rectangle, extended to the baseline for counted
 * characters. Whole-word caps keep their actual ink descent instead. */
export function docxDropCapBounds(character: string, size: number, bold: boolean, italic: boolean, family: DocxFontFamily, keepBaseline: boolean) {
  const {font} = metrics(bold, italic, family), box = font.glyphForCodePoint(character.codePointAt(0)!).bbox;
  const scale = size * 20 / font.unitsPerEm;
  const ascent = Math.ceil(box.maxY * scale), descent = -Math.floor(box.minY * scale);
  return {ascent: ascent + (keepBaseline && ascent > 0 ? Math.trunc(docxParagraphAscent(size, bold, italic, family) * 20 / 60) : 0),
    descent: keepBaseline && ascent > 0 ? 0 : descent};
}

/** StarMath's text rectangle includes ink borders and inclusive device bounds. */
export function docxMathTextBounds(text: string, size: number, italic: boolean) {
  const {font} = metrics(false, italic, "Times-Roman");
  const run = font.layout(text), scale = size / font.unitsPerEm;
  const width = run.advanceWidth * scale;
  // The reference exports in twips; its glyph rectangle has an inclusive
  // right edge in 1/100 mm, in addition to the 1/20-em ornament border.
  return {
    left: Math.min(0, Math.floor((run.bbox.minX * scale - size / 20) * 20) / 20),
    right: Math.max(width, Math.ceil((run.bbox.maxX * scale + size / 20 + 72 / 2540) * 20) / 20)
  };
}

/** Numeric StarMath tokens use Liberation Serif pair positioning. */
export function docxMathNumeralLayout(text: string, size: number) {
  const {font} = metrics(false, false, "Times-Roman");
  const run = font.layout(text), scale = size / font.unitsPerEm;
  let x = 0;
  const origins = run.positions.map(position => {
    const origin = x;
    x += position.xAdvance;
    return origin * scale;
  });
  // HarfBuzz shares legacy kern adjustments between the adjacent advances.
  // SmDrawingVisitor uses DrawStretchText; GenericSalLayout::Justify resets
  // the last origin to width minus that glyph's shaped advance, dropping its
  // half-pair offset. Fontkit assigns the entire pair to the left advance.
  const previous = run.positions.length - 2;
  if (previous >= 0) origins[previous + 1]! -=
    (run.positions[previous]!.xAdvance - run.glyphs[previous]!.advanceWidth) * scale / 2;
  return {origins, width: x * scale};
}

/** Writer's PDF reference device uses 720 dpi. Liberation faces deliberately
 * use descent-derived decorations (FontsDontUseUnderlineMetrics); other faces
 * use their OpenType underline metrics. Positions are PDF stroke centers. */
export function docxDoubleUnderline(size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica", resolved?: ParsedTrueTypeFont) {
  const {font} = metrics(bold, italic, family, resolved);
  const scale = size * 10 / font.unitsPerEm;
  let width: number, first: number, second: number;
  if (font.familyName && ["Liberation Sans", "Liberation Serif", "Liberation Mono"].includes(font.familyName)) {
    const ascent = Math.round(font.ascent * scale), descent = Math.round(-font.descent * scale);
    const boundedDescent = Math.min(descent || Math.max(1, Math.trunc(ascent / 10)), Math.trunc(ascent / 3));
    width = Math.max(1, Math.trunc((boundedDescent * 16 + 50) / 100));
    const gap = Math.max(width, 1 + Math.trunc(720 / 150));
    first = Math.trunc(descent / 2) + 1 - Math.max(1, Math.trunc(gap / 2)) - width;
    second = first + gap + width;
  } else {
    const thickness = font.underlineThickness * scale;
    width = Math.ceil(thickness * 2 / 3);
    first = Math.ceil(-font.underlinePosition * scale - thickness / 2);
    second = first + width * 2;
  }
  const center = Math.trunc(width / 2);
  return {width: width / 10, offsets: [-(first + center) / 10, -(second + center + width) / 10]};
}

/** Writer's waves: reference-device font metrics and alternating PDF v
 * curves. Finish the last half-wave, as PDFPage::appendWaveLine does. Yield
 * segments individually so retained output stays bounded and cancellable. */
export function* docxWaveUnderline(left: number, right: number, baseline: number, size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica", resolved?: ParsedTrueTypeFont, double = false, overline = false): Generator<Extract<PdfPathSegment, {kind: "move" | "cubic"}>> {
  if (right <= left) return;
  const {font} = metrics(bold, italic, family, resolved);
  const scale = size * 10 / font.unitsPerEm;
  let delta: number, offset: number;
  if (["Liberation Sans", "Liberation Serif", "Liberation Mono"].includes(font.familyName ?? "")) {
    const descent = Math.round(-font.descent * scale);
    delta = descent < 6 ? descent === 1 || descent === 2 ? descent : 3 : Math.round(descent / 2);
    offset = Math.trunc(descent / 2) + 1;
  } else {
    delta = Math.ceil(font.underlineThickness * scale * 2);
    offset = Math.ceil((font.underlineThickness - font.underlinePosition) * scale);
  }
  if (overline) offset = -10 * docxSingleOverline(size, bold, italic, family, resolved).offset;
  // drawWaveTextLine computes DOUBLEWAVE in integer logical twips, after
  // converting the device metrics. Its stroke is one twip (0.05pt).
  let separation = 0;
  if (double) {
    const original = delta * 2;
    const height = Math.max(original > 1 ? 2 : 1, Math.trunc(original / 3));
    const gap = Math.max(1, original - height * 2);
    offset += (Math.max(1, Math.trunc(gap / 2)) - 1) / 2;
    separation = (1 + gap) / 20;
    delta = height;
  }
  delta = Math.max(0.05, delta / 10);
  // PDFWriter truncates the layout width to whole 720dpi device pixels
  // before converting to logical twips. Quantize the span, not its endpoints,
  // so translation cannot add a half-wave at an exact boundary.
  const count = Math.ceil(Math.trunc((right - left) * 10) * 2 / Math.round(2 * delta * 20));
  for (let line = 0; line < (double ? 2 : 1); line++) {
    const y = baseline - offset / 10 - line * separation;
    yield {kind: "move", x: left, y};
    for (let index = 0; index < count; index++) {
      const x = left + index * 2 * delta;
      yield {kind: "cubic", x1: x, y1: y, x2: x + delta, y2: y + (index % 2 ? -delta : delta), x: x + 2 * delta, y};
    }
  }
}

/** PDFWriterImpl::drawShadow uses the selected font's ascent + descent on the
 * 720dpi PDF1 device. Integer division truncates towards zero, including tiny sizes. */
export function docxShadowOffset(size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica", resolved?: ParsedTrueTypeFont): number {
  const {font} = metrics(bold, italic, family, resolved);
  const scale = Math.round(size * 10) / font.unitsPerEm;
  const height = Math.round(font.ascent * scale) + Math.round(-font.descent * scale);
  return (1 + Math.trunc((height - 24) / 24)) / 10;
}

/** Writer reserves one quarter of the device font height for emphasis.
 * Kinds 1–4 follow DOCX; 5 encodes explicit none in retained runs; ODT uses
 * 6 for circle below, 7 for disc above, 8 for disc below and 9 for accent below. */
export function docxEmphasisMetrics(kind: number, size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica", resolved?: ParsedTrueTypeFont) {
  const {font} = metrics(bold, italic, family, resolved), scale = Math.round(size * 120) / font.unitsPerEm;
  const a = Math.round(font.ascent * scale), d = Math.round(-font.descent * scale);
  const extra = kind ? Math.max(1, Math.trunc((a + d) / 4)) : 0;
  const above = kind === 4 || kind === 6 || kind === 8 || kind === 9 ? 0 : extra, below = kind === 4 || kind === 6 || kind === 8 || kind === 9 ? extra : 0;
  const leading = Math.round(Math.round(font.lineGap * scale) / 6);
  const ascent = (Math.round((a + above) / 6) + leading) / 20;
  const height = (Math.round((a + d + above + below) / 6) + leading) / 20;
  return {ascent, descent: height - ascent, height};
}

/** PDFWriter's emphasis shapes use twips, but its placement offsets are on
 * the 720 dpi drawing device. Center shaped marks on the selected glyph ink,
 * so ligatures receive one mark and use their actual font metrics. */
export function docxEmphasisPath(character: string, kind: number, x: number, baseline: number, size: number, bold = false, italic = false, family: DocxFontFamily = "Helvetica", horizontalScale = 1, shaped?: {font: ParsedTrueTypeFont; id: number; skew: number}): PdfPathSegment[] {
  if (!kind || !character.trim()) return [];
  const {font} = metrics(bold, italic, family, shaped?.font), scale = size * 10 / font.unitsPerEm;
  const ascent = Math.round(font.ascent * scale), descent = Math.round(-font.descent * scale);
  const height = Math.max(1, Math.trunc((ascent + descent) / 4)) * 2;
  const dot = kind === 1 || kind === 4;
  const diameter = Math.max(1, Math.trunc(height * (dot ? 0.55 : 0.8)));
  const radius = Math.trunc(diameter / 2), border = Math.trunc(diameter * 0.15);
  let offset = dot ? Math.trunc(Math.trunc(height / 4) / 2) : 0;
  if (height - diameter >= 6) offset += 3;
  if (kind !== 4 && kind !== 6 && kind !== 8 && kind !== 9) offset += diameter;
  const glyph = shaped ? font.getGlyph(shaped.id) : font.glyphForCodePoint(character.codePointAt(0)!);
  // HarfBuzz synthetic slant transforms the glyph extents before Writer
  // centers emphasis. The same skew already paints the shaped glyph.
  const center = (glyph.bbox.minX + glyph.bbox.maxX + (shaped?.skew ?? 0) * (glyph.bbox.minY + glyph.bbox.maxY)) / 2;
  const left = x + center * size / font.unitsPerEm * horizontalScale - diameter / 20;
  const top = baseline + (kind === 4 || kind === 6 || kind === 8 || kind === 9 ? -descent - offset : ascent + offset) / 10;
  const point = (a: number, b: number) => ({x: left + a / 20, y: top - b / 20});
  const path: PdfPathSegment[] = [];
  if (kind === 3 || kind === 9) {
    // Accent outline coordinates from LibreOffice vcl/source/font/EmphasisMark.cxx.
    const positions = [[78,0],[348,79],[599,235],[843,469],[938,574],[990,669],[990,773],[990,843],[964,895],[921,947],[886,982],[860,999],[825,999],[764,999],[721,964],[686,895],[625,791],[556,660],[469,504],[400,400],[261,252],[61,61],[0,27],[9,0]];
    const p = (index: number) => point(Math.round(positions[index]![0]! * diameter / 1000), Math.round(positions[index]![1]! * diameter / 1000));
    path.push({kind: "move", ...p(0)});
    for (let i = 1; i < 19; i += 3) { const a = p(i), b = p(i + 1); path.push({kind: "cubic", x1: a.x, y1: a.y, x2: b.x, y2: b.y, ...p(i + 2)}); }
    path.push({kind: "line", ...p(19)});
    const a = p(20), b = p(21); path.push({kind: "cubic", x1: a.x, y1: a.y, x2: b.x, y2: b.y, ...p(22)});
    path.push({kind: "line", ...p(23)}, {kind: "close"});
  } else {
    for (const r of (kind === 2 || kind === 6) && border > 1 ? [radius, radius - border] : [radius]) {
      const k = r * 0.5522847498307936;
      path.push({kind: "move", ...point(radius + r, radius)});
      for (const [a,b,c,d,e,f] of [[r,k,k,r,0,r],[-k,r,-r,k,-r,0],[-r,-k,-k,-r,0,-r],[k,-r,r,-k,r,0]]) {
        const p1 = point(radius + a!, radius + b!), p2 = point(radius + c!, radius + d!);
        path.push({kind: "cubic", x1:p1.x,y1:p1.y,x2:p2.x,y2:p2.y,...point(radius + e!,radius + f!)});
      }
      path.push({kind: "close"});
    }
  }
  return path;
}
