import { retainOdtDocxRuby } from "./retained-odt-docx-ruby.js";
import { odtDocxHeading } from "./retained-odt-docx-headings.js";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { SofficeSnapshot } from "./retained-input.js";
import type { RetainedXml } from "@poe-code/office-xml";
import { OfficeXml } from "./retained-office-xml.js";
import { retainOdtColors } from "./retained-odt-colors.js";
import { retainOdtFonts } from "./retained-odt-fonts.js";

export interface OdtDocxRuns { readonly locales: IntegerTable; readonly rubies: IntegerTable | undefined; readonly positions: IntegerTable; readonly scales: IntegerTable; readonly spacing: IntegerTable; readonly fonts: IntegerTable; readonly complexFonts: IntegerTable; readonly asianFonts: IntegerTable; readonly colors: IntegerTable; readonly backgrounds: IntegerTable; readonly underlineColors: IntegerTable; readonly complexFamilies: IntegerTable; readonly families: IntegerTable; readonly asianFamilies: IntegerTable }

/** Resolve run properties once; scope stacks and text offsets stay in caller storage. */
export async function retainOdtDocxRuns(xml: RetainedXml, styles: RetainedXml | undefined, storage: PagedStorage, signal: AbortSignal): Promise<OdtDocxRuns | undefined> {
  const content = new OfficeXml(xml, storage, signal), definitions = styles ? new OfficeXml(styles, storage, signal) : undefined;
  await content.retain();
  if (definitions) await definitions.retain();
  const rubies = await retainOdtDocxRuby(content, definitions, storage, signal);
  const font = await retainOdtFonts(content, definitions, storage, signal);
  const paint = await retainOdtColors(content, definitions, storage, signal);
  const backgroundPaint = await retainOdtColors(content, definitions, storage, signal, "background-color");
  const underlinePaint = await retainOdtColors(content, definitions, storage, signal, "text-underline-color");
  const positions = new IntegerTable(storage), scales = new IntegerTable(storage), spacing = new IntegerTable(storage), colors = new IntegerTable(storage), backgrounds = new IntegerTable(storage), underlineColors = new IntegerTable(storage), complexFamilies = new IntegerTable(storage), families = new IntegerTable(storage), asianFamilies = new IntegerTable(storage);
  const locales = new IntegerTable(storage);
  let westernLanguage: SofficeSnapshot | undefined, westernCountry: SofficeSnapshot | undefined, asianLanguage: SofficeSnapshot | undefined, asianCountry: SofficeSnapshot | undefined, complexLanguage: SofficeSnapshot | undefined, complexCountry: SofficeSnapshot | undefined;
  let complexFace: SofficeSnapshot | undefined, face: SofficeSnapshot | undefined, headingFace: SofficeSnapshot | undefined, asianFace: SofficeSnapshot | undefined;
  const complexFonts = new IntegerTable(storage), asianFonts = new IntegerTable(storage), formats = new IntegerTable(storage), scopes = new IntegerTable(storage);
  // Numeric records: low byte is offset + 101; next byte is proportional size.
  // Complex record: bold bits 0–1, italic bits 2–3 (1 on, 2 explicit off), then half-point size.
  // Asian record: bold bits 0–1, italic bits 2–3 (1 on, 2 explicit off), then half-point size.
  let complexFormat = 0n, asianFormat = 0n, numeric = 0n, scale = 0n, characterSpacing = 0n, format = 0n, depth = 0, hasRuns = false;
  // Low bits: bold, italic, explicit upright; alignment: 8 super, 16 baseline, 24 sub.
  // Underline bits 5–9 retain the resolved pattern + 1 (0 absent, 1 explicit none).
  // Strike bits 10–11: 1 single, 2 explicit none, 3 double.
  // Small-caps bits 12–13: 1 on, 2 explicit off.
  // Case bits 14–15: 1 uppercase, 2 explicit off, 3 capitalize.
  // Bit 16: automatic kerning; outline bits 17–18: 1 on, 2 explicit off.
  // Shadow bits 19–20: 1 on, 2 explicit off.
  // Relief bits 21–22: 1 embossed, 2 explicit none, 3 engraved.
  // Remaining bits: size in DOCX half-points.
  for (let at = 0; at < content.count; at++) {
    const token = await content.token(at), name = token.kind === "start-name" ? await content.name(token.range) : "";
    // Structural spaces, tabs and refreshed document-info fields inherit the surrounding run.
    if (token.kind === "text" || token.kind === "start-name" && (name === "bibliography-mark" || name === "alphabetical-index-mark" || name === "alphabetical-index-mark-start" || name === "alphabetical-index-mark-end" || name === "chapter" || name === "s" || name === "sequence" || name === "sequence-ref" || name === "bookmark-ref" || name === "reference-ref" || name === "variable-get" || name === "user-field-get" || name === "text-input" || name === "drop-down" || name === "placeholder" || name === "paragraph-count" || name === "tab" || name === "line-break" || name === "title" || name === "description" || name === "subject" || name === "keywords" || name === "initial-creator" || name === "creator" || name === "word-count" || name === "character-count" || name === "editing-cycles" || name === "editing-duration" || name === "time" || name === "date" || name === "creation-date" || name === "modification-date" || name === "print-date" || name === "user-defined")) {
      for (const [slot, value] of [[0, westernLanguage], [2, westernCountry], [4, asianLanguage], [6, asianCountry], [8, complexLanguage], [10, complexCountry]] as const) if (value) {
        await locales.set(BigInt(token.range.start * 12 + slot), BigInt(value.position));
        await locales.set(BigInt(token.range.start * 12 + slot + 1), BigInt(value.size));
        hasRuns = true;
      }
      if (complexFace) {
        await complexFamilies.set(BigInt(token.range.start * 2), BigInt(complexFace.position));
        await complexFamilies.set(BigInt(token.range.start * 2 + 1), BigInt(complexFace.size));
        hasRuns = true;
      }
      if (face) {
        await families.set(BigInt(token.range.start * 2), BigInt(face.position));
        await families.set(BigInt(token.range.start * 2 + 1), BigInt(face.size));
        hasRuns = true;
      }
      if (asianFace) {
        await asianFamilies.set(BigInt(token.range.start * 2), BigInt(asianFace.position));
        await asianFamilies.set(BigInt(token.range.start * 2 + 1), BigInt(asianFace.size));
        hasRuns = true;
      }
      const color = await paint.get(BigInt(at));
      if (color) { await colors.set(BigInt(token.range.start), color); hasRuns = true; }
      const background = await backgroundPaint.get(BigInt(at));
      if (background) { await backgrounds.set(BigInt(token.range.start), background); hasRuns = true; }
      const underlineColor = await underlinePaint.get(BigInt(at));
      if (underlineColor && underlineColor <= 0x1000000n) { await underlineColors.set(BigInt(token.range.start), underlineColor); hasRuns = true; }
      if (characterSpacing) { await spacing.set(BigInt(token.range.start), characterSpacing); hasRuns = true; }
      if (scale) { await scales.set(BigInt(token.range.start), scale); hasRuns = true; }
      if (numeric) { await positions.set(BigInt(token.range.start), numeric); hasRuns = true; }
      if (asianFormat) { await asianFonts.set(BigInt(token.range.start), asianFormat); hasRuns = true; }
      if (complexFormat) { await complexFonts.set(BigInt(token.range.start), complexFormat); hasRuns = true; }
      if (format) { await formats.set(BigInt(token.range.start), format); hasRuns = true; }
    }
    if (token.kind === "start-name") {
      const first = at;
      while (++at < content.count && (await content.token(at)).kind !== "start-end") { /* Opening attributes. */ }
      if (at === content.count) break;
      const empty = (await content.token(at)).empty;
      if (!empty) {
        await scopes.set(BigInt(depth * 24 + 23), complexFormat);
        await scopes.set(BigInt(depth * 24 + 21), BigInt(complexFace?.position ?? 0));
        await scopes.set(BigInt(depth * 24 + 22), BigInt(complexFace?.size ?? 0));
        await scopes.set(BigInt(depth * 24 + 17), BigInt(complexLanguage?.position ?? 0));
        await scopes.set(BigInt(depth * 24 + 18), BigInt(complexLanguage?.size ?? 0));
        await scopes.set(BigInt(depth * 24 + 19), BigInt(complexCountry?.position ?? 0));
        await scopes.set(BigInt(depth * 24 + 20), BigInt(complexCountry?.size ?? 0));
        await scopes.set(BigInt(depth * 24 + 13), BigInt(asianLanguage?.position ?? 0));
        await scopes.set(BigInt(depth * 24 + 14), BigInt(asianLanguage?.size ?? 0));
        await scopes.set(BigInt(depth * 24 + 15), BigInt(asianCountry?.position ?? 0));
        await scopes.set(BigInt(depth * 24 + 16), BigInt(asianCountry?.size ?? 0));
        await scopes.set(BigInt(depth * 24 + 9), BigInt(westernLanguage?.position ?? 0));
        await scopes.set(BigInt(depth * 24 + 10), BigInt(westernLanguage?.size ?? 0));
        await scopes.set(BigInt(depth * 24 + 11), BigInt(westernCountry?.position ?? 0));
        await scopes.set(BigInt(depth * 24 + 12), BigInt(westernCountry?.size ?? 0));
        await scopes.set(BigInt(depth * 24), format);
        await scopes.set(BigInt(depth * 24 + 1), BigInt(face?.position ?? 0));
        await scopes.set(BigInt(depth * 24 + 2), BigInt(face?.size ?? 0));
        await scopes.set(BigInt(depth * 24 + 3), numeric);
        await scopes.set(BigInt(depth * 24 + 4), scale);
        await scopes.set(BigInt(depth * 24 + 5), characterSpacing);
        await scopes.set(BigInt(depth * 24 + 6), BigInt(asianFace?.position ?? 0));
        await scopes.set(BigInt(depth * 24 + 7), BigInt(asianFace?.size ?? 0));
        await scopes.set(BigInt(depth++ * 24 + 8), asianFormat);
      }
      const previousLanguage = westernLanguage, previousCountry = westernCountry, previousAsianLanguage = asianLanguage, previousAsianCountry = asianCountry, previousComplexLanguage = complexLanguage, previousComplexCountry = complexCountry;
      const previousComplexFormat = complexFormat, previousAsianFormat = asianFormat, previousFormat = format, previousFace = face, previousComplexFace = complexFace, previousAsianFace = asianFace, previousNumeric = numeric, previousScale = scale, previousSpacing = characterSpacing;
      if (name === "p" || name === "h" || name === "span" || name === "a" || name === "ruby-text") {
        const element = {name: token.range, first, open: at, end: at, body: {start: 0, length: 0}};
        const heading = name === "h" ? await odtDocxHeading(content, element) : undefined;
        if (heading && !headingFace) {
          const bytes = new TextEncoder().encode("Liberation Sans");
          headingFace = {position: await storage.append(bytes), size: bytes.length};
        }
        const underline = (format >> 5n) & 31n;
        const resolved = await font(element, (name === "span" || name === "a" || name === "ruby-text") ? "text" : "paragraph", (name === "span" || name === "a" || name === "ruby-text") ? {westernLanguage, westernCountry, asianLanguage, asianCountry, complexLanguage, complexCountry, complexSize: complexFormat >> 4n ? Number(complexFormat >> 4n) / 2 : undefined, complexBold: complexFormat & 1n ? true : complexFormat & 2n ? false : undefined, complexItalic: complexFormat & 4n ? true : complexFormat & 8n ? false : undefined, asianSize: asianFormat >> 4n ? Number(asianFormat >> 4n) / 2 : undefined, asianBold: asianFormat & 1n ? true : asianFormat & 2n ? false : undefined, asianItalic: asianFormat & 4n ? true : asianFormat & 8n ? false : undefined, face, asianFace, complexFace, autoKerning: Boolean(format & 65536n), relief: (format & 6291456n) === 6291456n ? "engraved" : format & 2097152n ? "embossed" : format & 4194304n ? "none" : undefined, shadow: format & 524288n ? true : format & 1048576n ? false : undefined, outline: format & 131072n ? true : format & 262144n ? false : undefined, characterSpacing: characterSpacing ? Number(characterSpacing - 2147483649n) : undefined, horizontalScale: scale ? Number(scale) : undefined, textTransform: (format & 49152n) === 49152n ? "capitalize" : format & 16384n ? "uppercase" : format & 32768n ? "none" : undefined, smallCaps: format & 4096n ? true : format & 8192n ? false : undefined, strike: (format & 3072n) === 3072n ? "double" : format & 1024n ? true : format & 2048n ? false : undefined, underline: name === "a" ? true : underline > 1n ? Number(underline - 1n) : underline === 1n ? false : undefined, bold: Boolean(format & 1n), size: name === "ruby-text" ? (Number(format >> 23n) || 24) / 4 : format >> 23n ? Number(format >> 23n) / 2 : undefined, textPosition: numeric ? {offset: Number(numeric & 255n) - 101, scale: Number(numeric >> 8n)} : (format & 24n) === 24n ? {offset: -101, scale: 58} : format & 8n ? {offset: 101, scale: 58} : format & 16n ? {offset: 0, scale: 100} : undefined, italic: format & 2n ? true : format & 4n ? false : undefined} : heading ? {...heading, face: headingFace} : undefined);
        westernLanguage = resolved.westernLanguage; westernCountry = resolved.westernCountry;
        asianLanguage = resolved.asianLanguage; asianCountry = resolved.asianCountry;
        complexLanguage = resolved.complexLanguage; complexCountry = resolved.complexCountry;
        face = resolved.face;
        complexFace = resolved.complexFace;
        complexFormat = (resolved.complexSize === undefined ? 0n : BigInt(Math.max(1, Math.round(resolved.complexSize * 2))) << 4n) | (resolved.complexBold === undefined ? 0n : resolved.complexBold ? 1n : 2n) | (resolved.complexItalic === undefined ? 0n : resolved.complexItalic ? 4n : 8n);
        asianFormat = (resolved.asianSize === undefined ? 0n : BigInt(Math.max(1, Math.round(resolved.asianSize * 2))) << 4n) | (resolved.asianBold === undefined ? 0n : resolved.asianBold ? 1n : 2n) | (resolved.asianItalic === undefined ? 0n : resolved.asianItalic ? 4n : 8n);
        asianFace = resolved.asianFace;
        // IntegerTable is unsigned; reserve zero for absent signed 32-bit twips.
        characterSpacing = resolved.characterSpacing === undefined ? 0n : BigInt(resolved.characterSpacing) + 2147483649n;
        // Word stores horizontal character scaling as an integer percentage, up to 600.
        scale = resolved.horizontalScale === undefined ? 0n : BigInt(Math.min(600, resolved.horizontalScale));
        // Writer simplifies named character-style escapement to automatic super/sub.
        if (resolved.textPosition?.namedStyle && resolved.textPosition.offset) {
          resolved.textPosition = {offset: Math.sign(resolved.textPosition.offset) * 101, scale: 58};
        }
        const position = resolved.textPosition;
        // Keep the original size in the scope; apply numeric scaling only on output.
        numeric = position?.offset && Math.abs(position.offset) <= 100 ? BigInt(position.offset + 101) | (BigInt(position.scale) << 8n) : 0n;
        const size = resolved.size === undefined ? 0n : BigInt(Math.max(1, Math.round(resolved.size * 2)));
        format = (size << 23n) | (resolved.relief === undefined ? 0n : resolved.relief === "embossed" ? 2097152n : resolved.relief === "engraved" ? 6291456n : 4194304n) | (resolved.shadow === undefined ? 0n : resolved.shadow ? 524288n : 1048576n) | (resolved.outline === undefined ? 0n : resolved.outline ? 131072n : 262144n) | (resolved.autoKerning ? 65536n : 0n) | (resolved.textTransform === undefined ? 0n : resolved.textTransform === "uppercase" ? 16384n : resolved.textTransform === "capitalize" ? 49152n : 32768n) | (resolved.smallCaps === undefined ? 0n : resolved.smallCaps ? 4096n : 8192n) | (resolved.strike === "double" ? 3072n : resolved.strike === true ? 1024n : resolved.strike === false ? 2048n : 0n) | (resolved.underline === undefined ? 0n : BigInt(Number(resolved.underline) + 1) << 5n) | (resolved.bold ? 1n : 0n) | (resolved.italic === undefined ? 0n : resolved.italic ? 2n : 4n) |
          (resolved.textPosition?.offset === -101 && resolved.textPosition.scale === 58 ? 24n : resolved.textPosition?.offset === 101 && resolved.textPosition.scale === 58 ? 8n : resolved.textPosition?.offset === 0 ? 16n : 0n);
        if (name === "p" || name === "h") {
          const color = await paint.get(BigInt(first));
          if (color) { await colors.set(BigInt(token.range.start), color); hasRuns = true; }
          for (const [slot, value] of [[0, westernLanguage], [2, westernCountry], [4, asianLanguage], [6, asianCountry], [8, complexLanguage], [10, complexCountry]] as const) if (value) {
            await locales.set(BigInt(token.range.start * 12 + slot), BigInt(value.position));
            await locales.set(BigInt(token.range.start * 12 + slot + 1), BigInt(value.size));
            hasRuns = true;
          }
          if (complexFace) {
            await complexFamilies.set(BigInt(token.range.start * 2), BigInt(complexFace.position));
            await complexFamilies.set(BigInt(token.range.start * 2 + 1), BigInt(complexFace.size));
            hasRuns = true;
          }
          if (face) {
            await families.set(BigInt(token.range.start * 2), BigInt(face.position));
            await families.set(BigInt(token.range.start * 2 + 1), BigInt(face.size));
            hasRuns = true;
          }
          if (asianFace) {
            await asianFamilies.set(BigInt(token.range.start * 2), BigInt(asianFace.position));
            await asianFamilies.set(BigInt(token.range.start * 2 + 1), BigInt(asianFace.size));
            hasRuns = true;
          }
          if (characterSpacing) { await spacing.set(BigInt(token.range.start), characterSpacing); hasRuns = true; }
          if (scale) { await scales.set(BigInt(token.range.start), scale); hasRuns = true; }
          if (numeric) { await positions.set(BigInt(token.range.start), numeric); hasRuns = true; }
          if (complexFormat) { await complexFonts.set(BigInt(token.range.start), complexFormat); hasRuns = true; }
          if (format) { await formats.set(BigInt(token.range.start), format); hasRuns = true; }
        }
      }
      if (empty) { complexFormat = previousComplexFormat; westernLanguage = previousLanguage; westernCountry = previousCountry; asianLanguage = previousAsianLanguage; asianCountry = previousAsianCountry; complexLanguage = previousComplexLanguage; complexCountry = previousComplexCountry; asianFormat = previousAsianFormat; format = previousFormat; face = previousFace; complexFace = previousComplexFace; asianFace = previousAsianFace; numeric = previousNumeric; scale = previousScale; characterSpacing = previousSpacing; }
    } else if (token.kind === "end-name" && depth) {
      format = await scopes.get(BigInt(--depth * 24)) ?? 0n;
      complexFormat = await scopes.get(BigInt(depth * 24 + 23)) ?? 0n;
      const complexFaceSize = Number(await scopes.get(BigInt(depth * 24 + 22)) ?? 0n);
      complexFace = complexFaceSize ? {position: Number(await scopes.get(BigInt(depth * 24 + 21))), size: complexFaceSize} : undefined;
      const complexLanguageSize = Number(await scopes.get(BigInt(depth * 24 + 18)) ?? 0n);
      complexLanguage = complexLanguageSize ? {position: Number(await scopes.get(BigInt(depth * 24 + 17))), size: complexLanguageSize} : undefined;
      const complexCountrySize = Number(await scopes.get(BigInt(depth * 24 + 20)) ?? 0n);
      complexCountry = complexCountrySize ? {position: Number(await scopes.get(BigInt(depth * 24 + 19))), size: complexCountrySize} : undefined;
      const asianLanguageSize = Number(await scopes.get(BigInt(depth * 24 + 14)) ?? 0n);
      asianLanguage = asianLanguageSize ? {position: Number(await scopes.get(BigInt(depth * 24 + 13))), size: asianLanguageSize} : undefined;
      const asianCountrySize = Number(await scopes.get(BigInt(depth * 24 + 16)) ?? 0n);
      asianCountry = asianCountrySize ? {position: Number(await scopes.get(BigInt(depth * 24 + 15))), size: asianCountrySize} : undefined;
      const languageSize = Number(await scopes.get(BigInt(depth * 24 + 10)) ?? 0n);
      westernLanguage = languageSize ? {position: Number(await scopes.get(BigInt(depth * 24 + 9))), size: languageSize} : undefined;
      const countrySize = Number(await scopes.get(BigInt(depth * 24 + 12)) ?? 0n);
      westernCountry = countrySize ? {position: Number(await scopes.get(BigInt(depth * 24 + 11))), size: countrySize} : undefined;
      asianFormat = await scopes.get(BigInt(depth * 24 + 8)) ?? 0n;
      characterSpacing = await scopes.get(BigInt(depth * 24 + 5)) ?? 0n;
      scale = await scopes.get(BigInt(depth * 24 + 4)) ?? 0n;
      numeric = await scopes.get(BigInt(depth * 24 + 3)) ?? 0n;
      const size = Number(await scopes.get(BigInt(depth * 24 + 2)) ?? 0n);
      face = size ? {position: Number(await scopes.get(BigInt(depth * 24 + 1))), size} : undefined;
      const asianFaceSize = Number(await scopes.get(BigInt(depth * 24 + 7)) ?? 0n);
      asianFace = asianFaceSize ? {position: Number(await scopes.get(BigInt(depth * 24 + 6))), size: asianFaceSize} : undefined;
    }
  }
  return hasRuns || rubies ? {locales, rubies, positions, scales, spacing, fonts: formats, complexFonts, asianFonts, colors, backgrounds, underlineColors, families, asianFamilies, complexFamilies} : undefined;
}
