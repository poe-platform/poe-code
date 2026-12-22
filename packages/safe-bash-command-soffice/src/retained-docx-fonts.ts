import { docxNoteAnchorKind } from "./docx-note-style.js";
import { docxRubyRuns } from "./docx-ruby.js";
import type { DocxNumbering } from "./retained-docx-numbering.js";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { docxFontFamilies, docxRunFont, docxThemeFont, type DocxFontFamily } from "./docx-run-font.js";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import type { RetainedSofficeContext } from "./retained-input.js";

/** Retain the rendering family and source-name span per run in caller storage. */
export async function retainDocxFonts(xml: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, context: RetainedSofficeContext, theme?: OfficeXml, numbering?: DocxNumbering, tableFonts?: IntegerTable, eastAsiaThemeLanguage?: string, complexThemeLanguage?: string, pdf = false): Promise<{defaultAsianFontFamily(): Promise<string | undefined>; defaultFontFamily(): Promise<string | undefined>; inheritedFamilies: IntegerTable; noteLabels: IntegerTable; runs: IntegerTable; runsCs: IntegerTable; runsAsian: IntegerTable; paragraphStyles: IntegerTable; markers: IntegerTable} | undefined> {
  let found = false;
  if (!pdf) for (const source of [xml, styles]) if (source) {
    for await (const ignored of source.elements(0, source.count, ["rFonts", "lang"], true, true)) { found = true; break; }
  }
  if (!found && !numbering && !pdf) return undefined;
  const noteLabels = new IntegerTable(storage);
  const inheritedFamilies = new IntegerTable(storage), markers = new IntegerTable(storage), fonts = new IntegerTable(storage), runsCs = new IntegerTable(storage), runsAsian = new IntegerTable(storage), paragraphStyles = new IntegerTable(storage), names = new SpanMap(storage, context.signal);
  const value = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    if (!range) return undefined;
    if (range.length > 128) throw new Error("Unsupported DOCX run font attribute");
    let text = "";
    for await (const bytes of owner.xml.value(range, true)) text += new TextDecoder().decode(bytes);
    return text;
  };
  const themeFonts: {major?: string | undefined; minor?: string | undefined} = {};
  const asianThemeFonts: {majorEastAsia?: string | undefined; minorEastAsia?: string | undefined} = {};
  const complexThemeFonts: {majorBidi?: string | undefined; minorBidi?: string | undefined} = {};
  // Theme languages, not run languages, select supplemental faces.
  const asianScript = new Map([
    ["zh-cn", "Hans"], ["zh-sg", "Hans"], ["zh-hans", "Hans"],
    ["zh-tw", "Hant"], ["zh-hk", "Hant"], ["zh-mo", "Hant"], ["zh-hant", "Hant"],
    ["ja-jp", "Jpan"], ["ko-kr", "Hang"]
  ]).get(eastAsiaThemeLanguage?.toLowerCase() ?? "");
  const complexScript = new Map([["he-il", "Hebr"], ["ar-sa", "Arab"]]).get(complexThemeLanguage?.toLowerCase() ?? "");
  if (theme) for (const name of ["major", "minor"] as const)
    for await (const group of theme.elements(0, theme.count, [name + "Font"])) {
      for await (const latin of theme.elements(group.open + 1, group.end, ["latin"], true)) themeFonts[name] = await value(theme, latin, "typeface");
      for await (const asian of theme.elements(group.open + 1, group.end, ["ea"], true)) asianThemeFonts[`${name}EastAsia`] = await value(theme, asian, "typeface");
      for await (const complex of theme.elements(group.open + 1, group.end, ["cs"], true)) complexThemeFonts[`${name}Bidi`] = await value(theme, complex, "typeface");
      if (asianScript || complexScript) for await (const font of theme.elements(group.open + 1, group.end, ["font"], true)) {
        const script = await value(theme, font, "script");
        if (!script || script !== asianScript && script !== complexScript) continue;
        const family = await value(theme, font, "typeface");
        if (!family) continue;
        if (script === asianScript) asianThemeFonts[`${name}EastAsia`] = family;
        if (script === complexScript) complexThemeFonts[`${name}Bidi`] = family;
      }
    }
  const key = async (text: string) => {
    const bytes = new TextEncoder().encode(text), position = storage.allocate(bytes.length);
    await storage.write(position, bytes);
    return {position, size: bytes.length};
  };
  type Font = {family: DocxFontFamily; source: {position: number; size: number}};
  let implicitFamily: DocxFontFamily = "Carlito", implicitFont: Font | undefined;
  // Direct and inherited slots can belong to different XML parts.
  type Western = {ascii?: {owner: OfficeXml; element: OfficeElement}; hAnsi?: {owner: OfficeXml; element: OfficeElement}};
  type Properties = {western?: Western; asian?: {position: number; size: number}; complex?: {position: number; size: number}; language?: string; asianLanguage?: string; asianTheme?: string};
  const westernFont = async (selection: Western | undefined, asciiOnly = false): Promise<Font | undefined> => {
    const ascii = selection?.ascii ? docxThemeFont(await value(selection.ascii.owner, selection.ascii.element, "asciiTheme"), await value(selection.ascii.owner, selection.ascii.element, "ascii"), themeFonts) : undefined;
    const hAnsi = asciiOnly && ascii !== undefined || !selection?.hAnsi ? undefined : docxThemeFont(await value(selection.hAnsi.owner, selection.hAnsi.element, "hAnsiTheme"), await value(selection.hAnsi.owner, selection.hAnsi.element, "hAnsi"), themeFonts);
    const family = docxRunFont(ascii, hAnsi);
    if (family) return {family, source: await key((ascii ?? hAnsi)!.trim())};
    // Apply the import default after authored slots, only for PDF rendering.
    return pdf ? implicitFont ??= {family: implicitFamily, source: await key(implicitFamily)} : undefined;
  };
  const properties = async (owner: OfficeXml, element: OfficeElement): Promise<Properties> => {
    const result: Properties = {};
    for await (const property of owner.elements(element.open + 1, element.end, ["rPr", "ruby"])) {
      if (await owner.name(property.name) === "ruby") break;
      for await (const font of owner.elements(property.open + 1, property.end, ["rFonts"], true)) {
        // Retain the selection; validate only after style and direct overrides.
        for (const name of ["ascii", "hAnsi"] as const) {
          if (await owner.attribute(font, name) || await owner.attribute(font, name + "Theme"))
            (result.western ??= {})[name] = {owner, element: font};
        }
        const asianTheme = await value(owner, font, "eastAsiaTheme");
        if (asianTheme !== undefined) result.asianTheme = asianTheme;
        const asian = (asianTheme === "majorEastAsia" || asianTheme === "minorEastAsia" ? asianThemeFonts[asianTheme] : undefined) || await value(owner, font, "eastAsia");
        if (asian !== undefined) result.asian = await key(asian);
        const complexTheme = await value(owner, font, "cstheme");
        const complex = (complexTheme === "majorBidi" || complexTheme === "minorBidi" ? complexThemeFonts[complexTheme] : undefined) || await value(owner, font, "cs");
        if (complex !== undefined) result.complex = await key(complex);
      }
      for await (const language of owner.elements(property.open + 1, property.end, ["lang"], true)) {
        const asian = await value(owner, language, "eastAsia");
        if (asian !== undefined) result.asianLanguage = asian;
        const complex = await value(owner, language, "bidi");
        if (complex !== undefined) result.language = complex;
      }
    }
    return result;
  };
  const anchorStyles: {footnote?: OfficeElement; endnote?: OfficeElement} = {};
  const noteStyles: {footnote?: OfficeElement; endnote?: OfficeElement} = {};
  let defaults: Properties = {}, paragraphStyle: OfficeElement | undefined, characterStyle: OfficeElement | undefined, count = 0;
  if (styles) {
    for await (const fallback of styles.elements(0, styles.count, ["rPrDefault"], true)) {
      // Encountering rPrDefault resets OOXML's initial Calibri face.
      implicitFamily = "Times New Roman";
      defaults = await properties(styles, fallback);
    }
    for await (const style of styles.elements(0, styles.count, ["style"])) {
      const id = await value(styles, style, "styleId");
      const type = pdf ? await value(styles, style, "type") : undefined;
      if (pdf && (type === "character" || type === "paragraph")) {
        let named = false;
        for await (const name of styles.elements(style.open + 1, style.end, ["name"], true)) {
          const range = await styles.attribute(name, "val");
          let label = "";
          // UI names do not share the font-attribute limit. Retain only enough
          // decoded bytes for a built-in label, including encoded spellings.
          if (range) for await (const bytes of styles.xml.value(range, true)) {
            context.signal.throwIfAborted();
            if (bytes.length) named = true;
            if (label.length + bytes.length > "footnote reference".length) { label = ""; break; }
            label += new TextDecoder().decode(bytes);
          }
          if (type === "character") {
            const anchorKind = docxNoteAnchorKind(label);
            if (anchorKind) anchorStyles[anchorKind] = style;
            if (label === "footnote reference" || label === "Footnote Reference") noteStyles.footnote = style;
            if (label === "endnote reference" || label === "Endnote Reference") noteStyles.endnote = style;
          }
        }
        // PDF font selection excludes unnamed styles, including defaults.
        if (!named) continue;
      }
      if (id) { await names.set(await key(id), {position: style.first, size: style.end + 1 - style.first}); count++; }
      if (["1", "true", "on"].includes(await value(styles, style, "default") ?? "")) {
        const defaultType = type ?? await value(styles, style, "type");
        if (defaultType === "paragraph") paragraphStyle = style;
        // PDF import retains the default flag as metadata, without selecting the character font.
        if (!pdf && defaultType === "character") characterStyle = style;
      }
    }
  }
  const lookup = async (owner: OfficeXml, element: OfficeElement, name: string): Promise<OfficeElement | undefined> => {
    for await (const selector of owner.elements(element.open + 1, element.end, [name, "ruby"], true)) {
      if (await owner.name(selector.name) === "ruby") break;
      const id = await value(owner, selector, "val"), span = id === undefined ? undefined : await names.get(await key(id));
      if (span && styles) for await (const style of styles.elements(span.position, span.position + span.size, ["style"])) return style;
    }
    return undefined;
  };
  const inherit = async (style: OfficeElement | undefined) => {
    let resolved: Properties = {};
    for (let visited = 0; style && styles; visited++) {
      context.signal.throwIfAborted();
      if (visited >= count) throw new Error("Invalid DOCX style inheritance cycle");
      const parent = await properties(styles, style);
      if (parent.western && resolved.western) resolved.western = {...parent.western, ...resolved.western};
      resolved = {...parent, ...resolved};
      style = await lookup(styles, style, "basedOn");
    }
    return resolved;
  };
  const anchorSelections = {
    footnoteReference: styles && anchorStyles.footnote ? (await properties(styles, anchorStyles.footnote)).western : undefined,
    endnoteReference: styles && anchorStyles.endnote ? (await properties(styles, anchorStyles.endnote)).western : undefined
  };
  let noteSelection: Western | undefined;
  if (pdf) for await (const root of xml.elements(0, xml.count, ["footnotes", "endnotes"], true)) {
    noteSelection = (await inherit(noteStyles[await xml.name(root.name) === "footnotes" ? "footnote" : "endnote"])).western;
    break;
  }
  // Slot zero supplies note-separator metrics, not ordinary paragraph runs.
  for await (const ignored of xml.elements(0, xml.count, ["footnoteReference", "endnoteReference"], true, true)) {
    const defaultFont = (await inherit(paragraphStyle)).western ?? defaults.western;
    if (defaultFont || pdf) {
      const resolved = await westernFont(defaultFont);
      if (resolved) await fonts.set(0n, BigInt(docxFontFamilies.indexOf(resolved.family) + 1));
    }
    break;
  }
  // Inspect decoded text in bounded chunks; numeric entities can require hAnsi.
  const isAscii = async (element: OfficeElement): Promise<boolean> => {
    for (let index = element.open + 1; index < element.end; index++) {
      const token = await xml.token(index);
      if (token.kind === "start-name" && ["noBreakHyphen", "softHyphen", "sym"].includes(await xml.name(token.range))) return false;
      if (token.kind !== "text" && token.kind !== "cdata") continue;
      for await (const bytes of token.kind === "cdata" ? xml.xml.read(token.range) : xml.xml.value(token.range, true)) {
        context.signal.throwIfAborted();
        if (bytes.some(byte => byte > 127)) return false;
      }
    }
    return true;
  };
  let fallbackCs: {position: number; size: number} | undefined;
  // Text-box paragraphs have their own paragraph styles, even inside a body run.
  async function* paragraphs() {
    for await (const start of xml.elements(0, xml.count, ["p"], true, true)) {
      for await (const paragraph of xml.elements(start.first, xml.count, ["p"], true)) {yield paragraph; break;}
    }
  }
  for await (const paragraph of paragraphs()) {
    const inherited = await inherit(await lookup(xml, paragraph, "pStyle") ?? paragraphStyle);
    const paragraphProperties = {...defaults, ...inherited};
    if (tableFonts && styles) {
      const selection: Western = {};
      for (const [slot, name] of (["ascii", "hAnsi"] as const).entries()) {
        const position = await tableFonts.get(BigInt(paragraph.first * 2 + slot));
        if (position === undefined) continue;
        for await (const font of styles.elements(Number(position), styles.count, ["rFonts"], true)) {
          if (await styles.attribute(font, name) || await styles.attribute(font, name + "Theme")) selection[name] = {owner: styles, element: font};
          break;
        }
      }
      if (selection.ascii || selection.hAnsi) paragraphProperties.western = {...selection, ...inherited.western};
    }
    const asciiOnly = await isAscii(paragraph);
    const paragraphSelection = paragraphProperties.western;
    const paragraphFont = await westernFont(paragraphSelection, asciiOnly);
    if (paragraphFont) {
      await paragraphStyles.set(BigInt(paragraph.first * 3 + 1), BigInt(paragraphFont.source.position));
      await paragraphStyles.set(BigInt(paragraph.first * 3 + 2), BigInt(paragraphFont.source.size));
    }
    if (noteSelection) {
      const label = await westernFont({...paragraphSelection, ...noteSelection}, true);
      if (label) await noteLabels.set(BigInt(paragraph.first), BigInt(docxFontFamilies.indexOf(label.family) + 1));
    }
    const paragraphCs = paragraphProperties.complex ?? (paragraphProperties.language?.toLowerCase() === "ar-sa" ? fallbackCs ??= await key("Noto Sans") : undefined);
    if (paragraphCs) {
      await runsCs.set(BigInt(paragraph.first * 2), BigInt(paragraphCs.position));
      await runsCs.set(BigInt(paragraph.first * 2 + 1), BigInt(paragraphCs.size));
    }
    let markSelection = paragraphSelection;
    for await (const propertiesElement of xml.elements(paragraph.open + 1, paragraph.end, ["pPr"]))
      markSelection = (await properties(xml, propertiesElement)).western ?? paragraphSelection;
    const markFont = markSelection === paragraphSelection ? paragraphFont : await westernFont(markSelection, asciiOnly);
    if (markFont) {
      await fonts.set(BigInt(paragraph.first * 3), BigInt(docxFontFamilies.indexOf(markFont.family) + 1));
      await fonts.set(BigInt(paragraph.first * 3 + 1), BigInt(markFont.source.position));
      await fonts.set(BigInt(paragraph.first * 3 + 2), BigInt(markFont.source.size));
    }
    const level = await numbering?.resolve(xml, paragraph);
    if (level) {
      const authored = (await properties(level.xml, level.definition)).western
        ?? (await inherit(await lookup(level.xml, level.definition, "rStyle"))).western;
      const selection = authored ?? markSelection;
      const font = await westernFont(selection);
      if (font) {
        await markers.set(BigInt(paragraph.first * 3), BigInt(docxFontFamilies.indexOf(font.family) + 1));
        // Keep the authored name separate from the rendering fallback.
        if (authored) {
          await markers.set(BigInt(paragraph.first * 3 + 1), BigInt(font.source.position));
          await markers.set(BigInt(paragraph.first * 3 + 2), BigInt(font.source.size));
        }
      }
    }
    for await (const run of docxRubyRuns(xml, paragraph)) {
      const character = await inherit(await lookup(xml, run, "rStyle") ?? characterStyle), direct = await properties(xml, run);
      const resolved = {...paragraphProperties, ...character, ...direct,
        western: {...paragraphProperties.western, ...character.western, ...direct.western}};
      const font = await westernFont(resolved.western, asciiOnly || await isAscii(run));
      if (noteSelection) for await (const marker of xml.elements(run.open + 1, run.end, ["footnoteRef", "endnoteRef"], true)) {
        const label = await westernFont({...resolved.western, ...noteSelection, ...direct.western}, true);
        if (label) await noteLabels.set(BigInt(marker.first), BigInt(docxFontFamilies.indexOf(label.family) + 1));
        break;
      }
      if (anchorSelections.footnoteReference || anchorSelections.endnoteReference)
        for await (const anchor of xml.elements(run.open + 1, run.end, ["footnoteReference", "endnoteReference"], true)) {
          const selection = await xml.name(anchor.name) === "footnoteReference" ? anchorSelections.footnoteReference : anchorSelections.endnoteReference;
          if (!selection) continue;
          const font = await westernFont(selection, true);
          if (font) await fonts.set(BigInt(anchor.first * 3), BigInt(docxFontFamilies.indexOf(font.family) + 1));
        }
      // Keep CTL family independent of Western rFonts attributes. Only the
      // qualified ar-SA default resolves to the bundled Noto Sans regular face.
      const complex = resolved.complex ?? (resolved.language?.toLowerCase() === "ar-sa" ? fallbackCs ??= await key("Noto Sans") : undefined);
      if (resolved.asian) {
        await runsAsian.set(BigInt(run.first * 2), BigInt(resolved.asian.position));
        await runsAsian.set(BigInt(run.first * 2 + 1), BigInt(resolved.asian.size));
      }
      if (complex) {
        await runsCs.set(BigInt(run.first * 2), BigInt(complex.position));
        await runsCs.set(BigInt(run.first * 2 + 1), BigInt(complex.size));
      }
      if (font) {
        // Equal font names do not make an authored run inherit its paragraph.
        if (paragraphFont && !character.western && !direct.western) await inheritedFamilies.set(BigInt(run.first), 1n);
        await fonts.set(BigInt(run.first * 3), BigInt(docxFontFamilies.indexOf(font.family) + 1));
        await fonts.set(BigInt(run.first * 3 + 1), BigInt(font.source.position));
        await fonts.set(BigInt(run.first * 3 + 2), BigInt(font.source.size));
      }
    }
  }
  return {inheritedFamilies, noteLabels, runs: fonts, runsCs, runsAsian, paragraphStyles, markers,
    // Editable export needs the authored default even without notes. Resolve it
    // on demand so unused defaults do not affect other conversion paths.
    async defaultAsianFontFamily() {
      const resolved = {...defaults, ...await inherit(paragraphStyle)};
      if (resolved.asian) return new TextDecoder().decode(await storage.read(resolved.asian.position, resolved.asian.size));
      // The qualified English Word import default has an independent Asian
      // slot. Keep it as family metadata, below authored/style/theme choices.
      return resolved.asianTheme === undefined && resolved.asianLanguage?.toLowerCase() === "en-us" ? "Noto Serif CJK SC" : undefined;
    },
    async defaultFontFamily() {
      const selection = (await inherit(paragraphStyle)).western ?? defaults.western;
      const font = await westernFont(selection);
      return font ? new TextDecoder().decode(await storage.read(font.source.position, font.source.size)) : undefined;
    }
  };
}
