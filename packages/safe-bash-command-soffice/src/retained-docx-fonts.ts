import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { docxFontFamilies, docxRunFont, docxThemeFont, type DocxFontFamily } from "./docx-run-font.js";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import type { RetainedSofficeContext } from "./retained-input.js";

/** Retain the rendering family and source-name span per run in caller storage. */
export async function retainDocxFonts(xml: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, context: RetainedSofficeContext, theme?: OfficeXml): Promise<{runs: IntegerTable; paragraphStyles: IntegerTable} | undefined> {
  let found = false;
  for (const source of [xml, styles]) if (source) {
    for await (const ignored of source.elements(0, source.count, ["rFonts"], true, true)) { found = true; break; }
  }
  if (!found) return undefined;
  const fonts = new IntegerTable(storage), paragraphStyles = new IntegerTable(storage), names = new SpanMap(storage, context.signal);
  const value = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    if (!range) return undefined;
    if (range.length > 128) throw new Error("Unsupported DOCX run font attribute");
    let text = "";
    for await (const bytes of owner.xml.value(range, true)) text += new TextDecoder().decode(bytes);
    return text;
  };
  const themeFonts: {major?: string | undefined; minor?: string | undefined} = {};
  if (theme) for (const name of ["major", "minor"] as const)
    for await (const group of theme.elements(0, theme.count, [name + "Font"]))
      for await (const latin of theme.elements(group.open + 1, group.end, ["latin"], true)) themeFonts[name] = await value(theme, latin, "typeface");
  const key = async (text: string) => {
    const bytes = new TextEncoder().encode(text), position = storage.allocate(bytes.length);
    await storage.write(position, bytes);
    return {position, size: bytes.length};
  };
  type Font = {family: DocxFontFamily; source: {position: number; size: number}};
  const properties = async (owner: OfficeXml, element: OfficeElement): Promise<Font | undefined> => {
    for await (const property of owner.elements(element.open + 1, element.end, ["rPr"]))
      for await (const font of owner.elements(property.open + 1, property.end, ["rFonts"], true)) {
        const ascii = docxThemeFont(await value(owner, font, "asciiTheme"), await value(owner, font, "ascii"), themeFonts);
        const hAnsi = docxThemeFont(await value(owner, font, "hAnsiTheme"), await value(owner, font, "hAnsi"), themeFonts);
        const family = docxRunFont(ascii, hAnsi);
        return family ? {family, source: await key((ascii ?? hAnsi)!.trim())} : undefined;
      }
    return undefined;
  };
  let defaults: Font | undefined, paragraphStyle: OfficeElement | undefined, characterStyle: OfficeElement | undefined, count = 0;
  if (styles) {
    for await (const fallback of styles.elements(0, styles.count, ["rPrDefault"])) defaults = await properties(styles, fallback);
    for await (const style of styles.elements(0, styles.count, ["style"])) {
      const id = await value(styles, style, "styleId");
      if (id) { await names.set(await key(id), {position: style.first, size: style.end + 1 - style.first}); count++; }
      if (["1", "true", "on"].includes(await value(styles, style, "default") ?? "")) {
        const type = await value(styles, style, "type");
        if (type === "paragraph") paragraphStyle = style;
        if (type === "character") characterStyle = style;
      }
    }
  }
  const lookup = async (owner: OfficeXml, element: OfficeElement, name: string): Promise<OfficeElement | undefined> => {
    for await (const selector of owner.elements(element.open + 1, element.end, [name], true)) {
      const id = await value(owner, selector, "val"), span = id === undefined ? undefined : await names.get(await key(id));
      if (span && styles) for await (const style of styles.elements(span.position, span.position + span.size, ["style"])) return style;
    }
    return undefined;
  };
  const inherit = async (style: OfficeElement | undefined) => {
    let family: Font | undefined;
    for (let visited = 0; style && styles; visited++) {
      context.signal.throwIfAborted();
      if (visited >= count) throw new Error("Invalid DOCX style inheritance cycle");
      family ??= await properties(styles, style);
      style = await lookup(styles, style, "basedOn");
    }
    return family;
  };
  const defaultFont = await inherit(paragraphStyle) ?? defaults;
  if (defaultFont) await fonts.set(0n, BigInt(docxFontFamilies.indexOf(defaultFont.family) + 1));
  for await (const paragraph of xml.elements(0, xml.count, ["p"], true)) {
    const paragraphFont = await inherit(await lookup(xml, paragraph, "pStyle") ?? paragraphStyle) ?? defaults;
    if (paragraphFont) {
      await paragraphStyles.set(BigInt(paragraph.first * 3 + 1), BigInt(paragraphFont.source.position));
      await paragraphStyles.set(BigInt(paragraph.first * 3 + 2), BigInt(paragraphFont.source.size));
    }
    let markFont = paragraphFont;
    for await (const propertiesElement of xml.elements(paragraph.open + 1, paragraph.end, ["pPr"]))
      markFont = await properties(xml, propertiesElement) ?? paragraphFont;
    if (markFont) {
      await fonts.set(BigInt(paragraph.first * 3), BigInt(docxFontFamilies.indexOf(markFont.family) + 1));
      await fonts.set(BigInt(paragraph.first * 3 + 1), BigInt(markFont.source.position));
      await fonts.set(BigInt(paragraph.first * 3 + 2), BigInt(markFont.source.size));
    }
    for await (const run of xml.elements(paragraph.open + 1, paragraph.end, ["r", "oMath", "oMathPara"])) {
      const inherited = await inherit(await lookup(xml, run, "rStyle") ?? characterStyle) ?? paragraphFont;
      const font = await properties(xml, run) ?? inherited;
      if (font) {
        await fonts.set(BigInt(run.first * 3), BigInt(docxFontFamilies.indexOf(font.family) + 1));
        await fonts.set(BigInt(run.first * 3 + 1), BigInt(font.source.position));
        await fonts.set(BigInt(run.first * 3 + 2), BigInt(font.source.size));
      }
    }
  }
  return {runs: fonts, paragraphStyles};
}
