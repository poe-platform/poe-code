import {docxTextAlignments} from "./docx-text-alignment.js";
import {docxParagraphs, docxParagraphProperties} from "./docx-paragraphs.js";
import type { DocxNumbering } from "./retained-docx-numbering.js";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { docxHeadingBeforeSpacing, docxParagraphLineCount, docxParagraphSpacing } from "./docx-paragraph-spacing.js";
import { docxLineSpacing } from "./docx-line-spacing.js";
import type { DocxTabStop } from "./docx-tab-stops.js";
import { docxParagraphBorder } from "./docx-paragraph-borders.js";
import { docxShading } from "./docx-shading.js";
import { docxIndent } from "./docx-indent.js";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";

/** Resolve paragraph alignment, indentation, spacing, tab stops and page breaks in bounded storage. */
export async function retainDocxParagraphProperties(xml: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, context: RetainedSofficeContext, pdf: boolean, doNotUseHTMLParagraphAutoSpacing = false, numbering?: DocxNumbering, tableAlignments?: IntegerTable, overrideTableStyleJustification = false, tableAfterSpacings?: IntegerTable, tableBefore?: IntegerTable, tableLineSpacing?: IntegerTable, tableRightIndents?: IntegerTable, tableHangingIndents?: IntegerTable, tableLeftIndents?: IntegerTable, tableFirstLineIndents?: IntegerTable, tableTabStops?: IntegerTable) {
  // In HTML-compatible mode, suppress automatic before spacing at body/cell
  // starts and automatic after spacing at cell ends (but not the body end).
  const firstParagraphs = new IntegerTable(storage);
  const lastCellParagraphs = new IntegerTable(storage);
  if (!doNotUseHTMLParagraphAutoSpacing) {
    let first = false, last: number | undefined;
    for (let index = 0; index < xml.count; index++) {
      const token = await xml.token(index);
      if (token.kind !== "start-name" && token.kind !== "end-name") continue;
      const name = await xml.name(token.range);
      if (token.kind === "start-name") {
        if (name === "body" || name === "tc") { first = true; last = undefined; }
        else if (name === "p" || name === "tbl") {
          if (first && name === "p") await firstParagraphs.set(BigInt(index), 1n);
          first = false;
          last = name === "p" ? index : undefined;
        }
      } else if (name === "tc" || name === "tbl") {
        if (name === "tc" && last !== undefined) await lastCellParagraphs.set(BigInt(last), 1n);
        last = undefined;
      }
    }
  }
  const hangingPunctuation = new IntegerTable(storage);
  const hyphenation = new IntegerTable(storage);
  const contexts = new IntegerTable(storage), backgrounds = new IntegerTable(storage), bottomBorders = new IntegerTable(storage), topBorders = new IntegerTable(storage), leftBorders = new IntegerTable(storage), rightBorders = new IntegerTable(storage);
  const styleDefinitions = new IntegerTable(storage);
  const textAlignments = new IntegerTable(storage);
  const unsnapped = new IntegerTable(storage), spacing = new IntegerTable(storage), suppressedLineNumbers = new IntegerTable(storage);
  const breaks = new IntegerTable(storage), alignments = new IntegerTable(storage), indents = new IntegerTable(storage), names = new SpanMap(storage, context.signal);
  // Keep authored false resets separate from the layout breaks added for sections.
  const paragraphBreaks = new IntegerTable(storage), keepNext = new IntegerTable(storage), keepLines = new IntegerTable(storage);
  const directions = new IntegerTable(storage), widows = new IntegerTable(storage), widowControls = new IntegerTable(storage), tabStops = new IntegerTable(storage);
  const key = async (owner: OfficeXml, element: OfficeElement, name: string): Promise<SofficeSnapshot | undefined> => {
    const range = await owner.attribute(element, name);
    if (!range) return undefined;
    const position = storage.allocate(0); let size = 0;
    for await (const bytes of owner.xml.value(range, true)) { context.signal.throwIfAborted(); await storage.append(bytes); size += bytes.length; }
    return {position, size};
  };
  const value = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    if (!range) return undefined;
    if (range.length > 64) return "";
    let text = "";
    for await (const bytes of owner.xml.value(range, true)) text += new TextDecoder().decode(bytes);
    return text;
  };
  const property = async (owner: OfficeXml, element: OfficeElement, name = "pageBreakBefore"): Promise<boolean | undefined> => {
    for await (const properties of docxParagraphProperties(owner, element))
      for await (const before of owner.elements(properties.open + 1, properties.end, [name], true))
        return [undefined, "1", "true", "on"].includes(await value(owner, before, "val"));
    return undefined;
  };
  const justification = async (owner: OfficeXml, element: OfficeElement, name = "jc"): Promise<string | undefined> => {
    for await (const properties of docxParagraphProperties(owner, element))
      for await (const alignment of owner.elements(properties.open + 1, properties.end, [name], true))
        return await value(owner, alignment, "val") ?? "";
    return undefined;
  };
  const background = async (owner: OfficeXml, element: OfficeElement): Promise<bigint | undefined> => {
    for await (const properties of docxParagraphProperties(owner, element))
      for await (const shading of owner.elements(properties.open + 1, properties.end, ["shd"], true)) {
        let themed = false;
        for (const name of ["themeFill", "themeFillTint", "themeFillShade", "themeColor", "themeTint", "themeShade"])
          if (await owner.attribute(shading, name)) themed = true;
        const fill = docxShading(await value(owner, shading, "val"), await value(owner, shading, "fill"), await value(owner, shading, "color"), themed, "paragraph");
        // Zero is an explicit transparent reset; an absent entry inherits.
        return fill === undefined ? 0n : BigInt(parseInt(fill, 16)) + 1n;
      }
    return undefined;
  };
  const paragraphBorder = async (owner: OfficeXml, element: OfficeElement, edge: "bottom" | "top" | "left" | "right"): Promise<bigint | undefined> => {
    for await (const properties of docxParagraphProperties(owner, element))
      for await (const borders of owner.elements(properties.open + 1, properties.end, ["pBdr"], true))
        for await (const entry of owner.elements(borders.open + 1, borders.end, [edge], true)) {
          const style = await value(owner, entry, "val");
          if (style === "none" || style === "nil") return 0n;
          const color = await value(owner, entry, "color"), space = await value(owner, entry, "space");
          // Unsupported authored borders still mask inherited supported borders.
          if (style !== "single" || !color || color === "auto" || Number(space ?? 0) !== 0) return 1n;
          for (const name of ["themeColor", "themeTint", "themeShade"])
            if (await owner.attribute(entry, name)) return 1n;
          const border = docxParagraphBorder(style, await value(owner, entry, "sz"), color, space)!;
          // Zero clears, one masks unsupported values; solids pack eighth-points and RGB.
          return (BigInt(border.width * 8) << 24n | BigInt(parseInt(border.color, 16))) + 2n;
        }
    return undefined;
  };
  const numberingId = async (owner: OfficeXml, element: OfficeElement): Promise<string | undefined> => {
    for await (const properties of docxParagraphProperties(owner, element))
      for await (const numbering of owner.elements(properties.open + 1, properties.end, ["numPr"]))
        for await (const id of owner.elements(numbering.open + 1, numbering.end, ["numId"], true))
          return value(owner, id, "val");
    return undefined;
  };
  const indentation = async (owner: OfficeXml, element: OfficeElement): Promise<(string | undefined)[]> => {
    for await (const properties of docxParagraphProperties(owner, element))
      for await (const indent of owner.elements(properties.open + 1, properties.end, ["ind"], true))
        return [await value(owner, indent, "start") ?? await value(owner, indent, "left"), await value(owner, indent, "firstLine"), await value(owner, indent, "hanging"), await value(owner, indent, "end") ?? await value(owner, indent, "right")];
    return [undefined, undefined, undefined, undefined];
  };
  const spaces = async (owner: OfficeXml, element: OfficeElement): Promise<(string | undefined)[]> => {
    for await (const properties of docxParagraphProperties(owner, element))
      for await (const spacing of owner.elements(properties.open + 1, properties.end, ["spacing"], true)) {
        const values = [await value(owner, spacing, "before"), await value(owner, spacing, "after"), await value(owner, spacing, "line"), await value(owner, spacing, "lineRule")];
        if (owner === xml) {
          if (["1", "true", "on"].includes(await value(owner, spacing, "beforeAutospacing") ?? ""))
            values[0] = doNotUseHTMLParagraphAutoSpacing ? "100" : await firstParagraphs.get(BigInt(element.first)) ? "0" : "280";
          else values[0] ??= docxParagraphLineCount(await value(owner, spacing, "beforeLines"));
          if (["1", "true", "on"].includes(await value(owner, spacing, "afterAutospacing") ?? ""))
            values[1] = doNotUseHTMLParagraphAutoSpacing ? "100" : await lastCellParagraphs.get(BigInt(element.first)) ? "0" : "280";
          else values[1] ??= docxParagraphLineCount(await value(owner, spacing, "afterLines"));
        }
        // An explicit auto rule without a value resets inherited spacing to single.
        if (values[3] === "auto") values[2] ??= "240";
        return values;
      }
    return [undefined, undefined, undefined, undefined];
  };
  // Resolve nearest definitions first; a clear stop masks the same inherited position.
  const inheritTab = async (owner: OfficeXml, tab: OfficeElement, stops: Map<number, Pick<DocxTabStop, "alignment" | "leader"> | undefined>) => {
    context.signal.throwIfAborted();
    const valueAlignment = await value(owner, tab, "val"), alignment = valueAlignment === "num" ? "left" : valueAlignment;
    const position = (await value(owner, tab, "pos"))?.trim();
    const digits = position?.startsWith("-") ? position.slice(1) : position;
    if (!digits || [...digits].some(char => char < "0" || char > "9") || !Number.isSafeInteger(Number(position)))
      throw new Error("Invalid DOCX tab stops");
    const twips = Number(position);
    if (stops.has(twips)) return;
    if (stops.size >= 64) throw new Error("Unsupported DOCX tab stops: more than 64 stops");
    const leader = await value(owner, tab, "leader");
    stops.set(twips, alignment === "left" || alignment === "right" || alignment === "center" || alignment === "decimal" ? {alignment, leader: leader === "dot" || leader === "hyphen" || leader === "middleDot" ? leader : leader === "underscore" || leader === "heavy" ? "underscore" : undefined} : undefined);
  };
  const inheritTabs = async (owner: OfficeXml, element: OfficeElement, stops: Map<number, Pick<DocxTabStop, "alignment" | "leader"> | undefined>) => {
    for await (const properties of docxParagraphProperties(owner, element))
      for await (const tabs of owner.elements(properties.open + 1, properties.end, ["tabs", "pPrChange"], true)) {
        if (await owner.name(tabs.name) !== "tabs") continue;
        for await (const tab of owner.elements(tabs.open + 1, tabs.end, ["tab"], true)) await inheritTab(owner, tab, stops);
      }
  };
  const defaultTabs = new Map<number, Pick<DocxTabStop, "alignment" | "leader"> | undefined>();
  let defaultBackground: bigint | undefined, defaultBottomBorder: bigint | undefined, defaultTopBorder: bigint | undefined, defaultLeftBorder: bigint | undefined, defaultRightBorder: bigint | undefined;
  let defaultSpacing: (string | undefined)[] = [];
  let hasImportedDefaults = false;
  let defaultIndent: (string | undefined)[] = [];
  let defaultKeepNext: boolean | undefined, defaultKeepLines: boolean | undefined;
  let defaults: boolean | undefined, defaultStyle: OfficeElement | undefined, count = 0;
  let defaultTextAlignment: string | undefined;
  let defaultOverflowPunct: boolean | undefined;
  let defaultSuppressAutoHyphens: boolean | undefined;
  let defaultSnapToGrid: boolean | undefined;
  let defaultAlignment: string | undefined, defaultSuppressLineNumbers: boolean | undefined;
  let defaultRtl: boolean | undefined, defaultWidows: boolean | undefined, defaultContextualSpacing: boolean | undefined;
  if (styles) {
    for await (const fallback of styles.elements(0, styles.count, ["pPrDefault"])) {
      for await (const ignoredProperties of styles.elements(fallback.open + 1, fallback.end, ["pPr"], true)) hasImportedDefaults = true;
      defaults = await property(styles, fallback);
      defaultKeepNext = await property(styles, fallback, "keepNext");
      defaultKeepLines = await property(styles, fallback, "keepLines");
      defaultBackground = await background(styles, fallback);
      defaultBottomBorder = await paragraphBorder(styles, fallback, "bottom");
      defaultTopBorder = await paragraphBorder(styles, fallback, "top");
      defaultLeftBorder = await paragraphBorder(styles, fallback, "left");
      defaultRightBorder = await paragraphBorder(styles, fallback, "right");
      defaultRtl = await property(styles, fallback, "bidi");
      defaultWidows = await property(styles, fallback, "widowControl");
      defaultContextualSpacing = await property(styles, fallback, "contextualSpacing");
      defaultOverflowPunct = await property(styles, fallback, "overflowPunct");
      defaultSnapToGrid = await property(styles, fallback, "snapToGrid");
      defaultSuppressAutoHyphens = await property(styles, fallback, "suppressAutoHyphens");
      defaultSuppressLineNumbers = await property(styles, fallback, "suppressLineNumbers");
      defaultAlignment = await justification(styles, fallback);
      defaultTextAlignment = await justification(styles, fallback, "textAlignment");
      defaultIndent = await indentation(styles, fallback);
      defaultSpacing = await spaces(styles, fallback);
      await inheritTabs(styles, fallback, defaultTabs);
    }
    for await (const style of styles.elements(0, styles.count, ["style"])) {
      if (await value(styles, style, "type") !== "paragraph") continue;
      const id = await key(styles, style, "styleId");
      if (!id) continue;
      await names.set(id, {position: style.first, size: style.end + 1 - style.first}); count++;
      if (["1", "true", "on"].includes(await value(styles, style, "default") ?? "")) defaultStyle = style;
    }
  }
  const lookup = async (owner: OfficeXml, element: OfficeElement, name: string): Promise<OfficeElement | undefined> => {
    for await (const selector of owner.elements(element.open + 1, element.end, [name, "txbxContent"], true)) {
      if (await owner.name(selector.name) === "txbxContent") continue;
      const id = await key(owner, selector, "val"), span = id && await names.get(id);
      if (span && styles) for await (const style of styles.elements(span.position, span.position + span.size, ["style"])) return style;
    }
    return undefined;
  };
  for await (const paragraph of docxParagraphs(xml)) {
    const stops = new Map<number, Pick<DocxTabStop, "alignment" | "leader"> | undefined>();
    await inheritTabs(xml, paragraph, stops);
    let enabled = await property(xml, paragraph);
    let keep = await property(xml, paragraph, "keepNext");
    let lines = await property(xml, paragraph, "keepLines");
    let fill = await background(xml, paragraph);
    let bottom = await paragraphBorder(xml, paragraph, "bottom");
    let top = await paragraphBorder(xml, paragraph, "top");
    let left = await paragraphBorder(xml, paragraph, "left");
    let right = await paragraphBorder(xml, paragraph, "right");
    let rtl = await property(xml, paragraph, "bidi");
    let widowControl = await property(xml, paragraph, "widowControl");
    let contextualSpacing = await property(xml, paragraph, "contextualSpacing");
    let overflowPunct = await property(xml, paragraph, "overflowPunct");
    let snapToGrid = await property(xml, paragraph, "snapToGrid");
    let suppressAutoHyphens = await property(xml, paragraph, "suppressAutoHyphens");
    let suppressLineNumbers = await property(xml, paragraph, "suppressLineNumbers");
    const directAlignment = await justification(xml, paragraph);
    let textAlignment = await justification(xml, paragraph, "textAlignment");
    let alignment: string | undefined;
    const indent = await indentation(xml, paragraph);
    const styleIndent: (string | undefined)[] = [];
    const paragraphNumbering = await numberingId(xml, paragraph);
    let styleNumbering: string | undefined;
    const paragraphSpacing = await spaces(xml, paragraph);
    let style = await lookup(xml, paragraph, "pStyle") ?? defaultStyle;
    const isDefaultStyle = style?.first === defaultStyle?.first;
    // Contextual spacing compares the selected style, not its parent identity.
    const styleIdentity = style ? style.first + 1 : 0;
    for (let visited = 0; style && styles; visited++) {
      context.signal.throwIfAborted();
      if (visited >= count) throw new Error("Invalid DOCX style inheritance cycle");
      await inheritTabs(styles, style, stops);
      enabled ??= await property(styles, style);
      keep ??= await property(styles, style, "keepNext");
      lines ??= await property(styles, style, "keepLines");
      fill ??= await background(styles, style);
      bottom ??= await paragraphBorder(styles, style, "bottom");
      top ??= await paragraphBorder(styles, style, "top");
      left ??= await paragraphBorder(styles, style, "left");
      right ??= await paragraphBorder(styles, style, "right");
      rtl ??= await property(styles, style, "bidi");
      widowControl ??= await property(styles, style, "widowControl");
      contextualSpacing ??= await property(styles, style, "contextualSpacing");
      overflowPunct ??= await property(styles, style, "overflowPunct");
      snapToGrid ??= await property(styles, style, "snapToGrid");
      suppressAutoHyphens ??= await property(styles, style, "suppressAutoHyphens");
      suppressLineNumbers ??= await property(styles, style, "suppressLineNumbers");
      alignment ??= await justification(styles, style);
      textAlignment ??= await justification(styles, style, "textAlignment");
      styleNumbering ??= await numberingId(styles, style);
      const inherited = await indentation(styles, style);
      if (styleIndent[1] !== undefined || styleIndent[2] !== undefined) { inherited[1] = undefined; inherited[2] = undefined; }
      for (let index = 0; index < inherited.length; index++) styleIndent[index] ??= inherited[index];
      const inheritedSpacing = await spaces(styles, style);
      for (let index = 0; index < paragraphSpacing.length; index++) paragraphSpacing[index] ??= inheritedSpacing[index];
      if (pdf && paragraphSpacing[0] === undefined && !hasImportedDefaults) {
        let parent: string | undefined, name: string | undefined;
        for await (const entry of styles.elements(style.open + 1, style.end, ["basedOn", "name"], true)) {
          if (await styles.name(entry.name) === "basedOn") parent = await value(styles, entry, "val");
          else name = await value(styles, entry, "val");
        }
        paragraphSpacing[0] = docxHeadingBeforeSpacing(name, parent, hasImportedDefaults);
      }
      const parent = await lookup(styles, style, "basedOn");
      if (!pdf && !await styleDefinitions.get(BigInt(style.first + 1))) {
        let label: SofficeSnapshot | undefined;
        for await (const name of styles.elements(style.open + 1, style.end, ["name"], true)) {
          label = await key(styles, name, "val"); break;
        }
        label ??= await key(styles, style, "styleId");
        const bytes = new Uint8Array(24), view = new DataView(bytes.buffer);
        view.setFloat64(0, label?.position ?? 0); view.setFloat64(8, label?.size ?? 0);
        view.setFloat64(16, parent ? parent.first + 1 : 0);
        await styleDefinitions.set(BigInt(style.first + 1), BigInt(await storage.append(bytes)));
      }
      style = parent;
    }
    // Disabling a numbered style clears its left and first-line indents, including inherited values.
    if (paragraphNumbering === "0" && styleNumbering !== undefined && styleNumbering !== "0") {
      styleIndent[0] = "0"; styleIndent[1] = "0"; styleIndent[2] = undefined;
    }
    const list = await numbering?.resolve(xml, paragraph);
    if (list) await inheritTabs(list.xml, list.definition, stops);
    const tableTabs = await tableTabStops?.get(BigInt(paragraph.first));
    if (styles && tableTabs !== undefined) {
      const position = Number(tableTabs), count = (await storage.read(position, 1))[0]!;
      const bytes = await storage.read(position + 1, count * 8), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      for (let index = 0; index < count; index++) {
        const first = view.getFloat64(index * 8);
        for await (const tab of styles.elements(first, styles.count, ["tab"], true)) {
          await inheritTab(styles, tab, stops);
          break;
        }
      }
    }
    for (const [position, alignment] of defaultTabs) if (!stops.has(position)) {
      if (stops.size >= 64) throw new Error("Unsupported DOCX tab stops: more than 64 stops");
      stops.set(position, alignment);
    }
    const resolvedStops = [...stops].filter(([, alignment]) => alignment !== undefined).sort(([a], [b]) => a - b);
    if (resolvedStops.length) {
      const bytes = new Uint8Array(1 + resolvedStops.length * 10), view = new DataView(bytes.buffer);
      bytes[0] = resolvedStops.length;
      for (const [index, [position, alignment]] of resolvedStops.entries()) {
        view.setFloat64(1 + index * 10, position);
        bytes[1 + index * 10 + 8] = alignment?.alignment === "decimal" ? 1 : alignment?.alignment === "right" ? 2 : alignment?.alignment === "center" ? 3 : 0;
        bytes[1 + index * 10 + 9] = alignment?.leader === "dot" ? 1 : alignment?.leader === "underscore" ? 2 : alignment?.leader === "hyphen" ? 3 : alignment?.leader === "middleDot" ? 4 : 0;
      }
      await tabStops.set(BigInt(paragraph.first), BigInt(await storage.append(bytes)));
    }
    textAlignment ??= defaultTextAlignment;
    const textAlignmentIndex = docxTextAlignments.findIndex(value => value === textAlignment);
    if (textAlignmentIndex >= 0) await textAlignments.set(BigInt(paragraph.first), BigInt(textAlignmentIndex));
    right ??= defaultRightBorder;
    if (right !== undefined) await rightBorders.set(BigInt(paragraph.first), right);
    left ??= defaultLeftBorder;
    if (left !== undefined) await leftBorders.set(BigInt(paragraph.first), left);
    top ??= defaultTopBorder;
    if (top !== undefined) await topBorders.set(BigInt(paragraph.first), top);
    bottom ??= defaultBottomBorder;
    if (bottom !== undefined) await bottomBorders.set(BigInt(paragraph.first), bottom);
    fill ??= defaultBackground;
    if (fill !== undefined) await backgrounds.set(BigInt(paragraph.first), fill);
    await contexts.set(BigInt(paragraph.first), BigInt(styleIdentity) * 2n + BigInt(contextualSpacing ?? defaultContextualSpacing ?? false));
    // Word overflowPunct disables hanging punctuation in the Writer import.
    await hangingPunctuation.set(BigInt(paragraph.first), BigInt(!(overflowPunct ?? defaultOverflowPunct ?? false)));
    suppressAutoHyphens ??= defaultSuppressAutoHyphens;
    if (suppressAutoHyphens !== undefined) await hyphenation.set(BigInt(paragraph.first), BigInt(!suppressAutoHyphens));
    if ((snapToGrid ?? defaultSnapToGrid) === false) await unsnapped.set(BigInt(paragraph.first), 1n);
    if (suppressLineNumbers ?? defaultSuppressLineNumbers) await suppressedLineNumbers.set(BigInt(paragraph.first), 1n);
    widowControl ??= defaultWidows;
    if (widowControl !== undefined) await widowControls.set(BigInt(paragraph.first), BigInt(widowControl));
    if (widowControl ?? true) await widows.set(BigInt(paragraph.first), 1n);
    lines ??= defaultKeepLines;
    if (lines !== undefined) await keepLines.set(BigInt(paragraph.first), BigInt(lines));
    keep ??= defaultKeepNext;
    if (keep !== undefined) await keepNext.set(BigInt(paragraph.first), BigInt(keep));
    enabled ??= defaults;
    if (enabled !== undefined) await paragraphBreaks.set(BigInt(paragraph.first), BigInt(enabled));
    if (enabled) await breaks.set(BigInt(paragraph.first), 1n);
    const tableAlignment = await tableAlignments?.get(BigInt(paragraph.first));
    // Only the default paragraph style's left alignment has the compatibility exception.
    if (tableAlignment !== undefined && (alignment === undefined || isDefaultStyle && alignment === "left" && !overrideTableStyleJustification))
      alignment = tableAlignment === 1n ? "center" : tableAlignment === 2n ? "right" : tableAlignment === 3n ? "both" : "left";
    alignment = directAlignment ?? alignment ?? defaultAlignment;
    alignment = alignment === "start" ? "left" : alignment === "end" ? "right" : alignment;
    if (rtl ?? defaultRtl) {
      await directions.set(BigInt(paragraph.first), 1n);
      // Writer reverses paragraph justification in an RTL context.
      alignment = alignment === "right" ? "left" : alignment === undefined || alignment === "left" ? "right" : alignment;
    }
    const tableFirstLineIndent = await tableFirstLineIndents?.get(BigInt(paragraph.first));
    const tableIndentPosition = await tableLeftIndents?.get(BigInt(paragraph.first));
    let tableLeftIndent: string | undefined;
    if (tableIndentPosition !== undefined) {
      const bytes = await storage.read(Number(tableIndentPosition), 8);
      tableLeftIndent = String(new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0));
    }
    const tableHangingIndent = await tableHangingIndents?.get(BigInt(paragraph.first));
    const tableRightIndent = await tableRightIndents?.get(BigInt(paragraph.first));
    const levelIndent = list ? await indentation(list.xml, list.definition) : [];
    const directNumbering = list && paragraphNumbering !== undefined;
    // Direct numbering outranks style indents; style-supplied numbering does not.
    for (const inherited of [...(directNumbering ? [levelIndent, styleIndent] : [styleIndent, levelIndent]), [tableLeftIndent, tableFirstLineIndent?.toString(), tableHangingIndent?.toString(), tableRightIndent?.toString()], [...defaultIndent]]) {
      if (indent[1] !== undefined || indent[2] !== undefined) { inherited[1] = undefined; inherited[2] = undefined; }
      for (let index = 0; index < indent.length; index++) indent[index] ??= inherited[index];
    }
    if (indent.some(value => value !== undefined)) {
      const resolved = docxIndent(indent[0], indent[1], indent[2], indent[3]);
      const bytes = new Uint8Array(24), view = new DataView(bytes.buffer);
      view.setFloat64(0, resolved.left); view.setFloat64(8, resolved.firstLine); view.setFloat64(16, resolved.right ?? 0);
      await indents.set(BigInt(paragraph.first), BigInt(await storage.append(bytes)));
    }
    const inheritedBefore = await tableBefore?.get(BigInt(paragraph.first));
    const inheritedAfter = await tableAfterSpacings?.get(BigInt(paragraph.first));
    const before = docxParagraphSpacing(paragraphSpacing[0])
      ?? (inheritedBefore === undefined ? undefined : Number(inheritedBefore) / 20)
      ?? docxParagraphSpacing(defaultSpacing[0]);
    const after = docxParagraphSpacing(paragraphSpacing[1])
      ?? (inheritedAfter === undefined ? undefined : Number(inheritedAfter) / 20)
      ?? docxParagraphSpacing(defaultSpacing[1]);
    const inheritedLine = await tableLineSpacing?.get(BigInt(paragraph.first) * 2n);
    const inheritedRule = await tableLineSpacing?.get(BigInt(paragraph.first) * 2n + 1n);
    if (inheritedLine !== undefined) paragraphSpacing[2] ??= String(inheritedLine);
    if (inheritedRule !== undefined) paragraphSpacing[3] ??= inheritedRule === 1n ? "exact" : inheritedRule === 2n ? "atLeast" : "auto";
    for (let index = 2; index < paragraphSpacing.length; index++) paragraphSpacing[index] ??= defaultSpacing[index];
    const line = docxLineSpacing(paragraphSpacing[2], paragraphSpacing[3]), index = BigInt(paragraph.first) * 4n;
    if (before !== undefined) await spacing.set(index, BigInt(Math.round(before * 20)) + 1n);
    if (after !== undefined) await spacing.set(index + 1n, BigInt(Math.round(after * 20)) + 1n);
    if (line) {
      await spacing.set(index + 2n, BigInt(line.line));
      if (line.rule !== "auto") await spacing.set(index + 3n, line.rule === "exact" ? 1n : 2n);
    }
    if (alignment === "center" || alignment === "right" || alignment === "both" || alignment === "distribute") await alignments.set(BigInt(paragraph.first), alignment === "center" ? 1n : alignment === "right" ? 2n : alignment === "both" ? 3n : 4n);
  }
  // A sectPr ends its section, but its type describes how that section starts.
  // Keep only the incoming section's first block until its properties arrive.
  let sectionStart: number | undefined, afterSection = false;
  for await (const block of xml.elements(0, xml.count, ["p", "tbl", "sectPr"], true)) {
    const name = await xml.name(block.name);
    if (afterSection && name !== "sectPr") { sectionStart = block.first; afterSection = false; }
    let section: OfficeElement | undefined = name === "sectPr" ? block : undefined;
    if (name === "p") for await (const properties of xml.elements(block.open + 1, block.end, ["pPr"])) {
      for await (const candidate of xml.elements(properties.open + 1, properties.end, ["sectPr"], true)) { section = candidate; break; }
    }
    if (!section) continue;
    let type: string | undefined, columnCount = 1;
    for await (const setting of xml.elements(section.open + 1, section.end, ["type", "cols"], true)) {
      if (await xml.name(setting.name) === "type") type = await value(xml, setting, "val");
      else columnCount = Number(await value(xml, setting, "num") ?? 1);
    }
    if (sectionStart !== undefined && (type === undefined || type === "nextPage" || type === "oddPage" || type === "evenPage" ||
        type === "nextColumn" && columnCount === 1)) await breaks.set(BigInt(sectionStart), 1n);
    sectionStart = undefined; afterSection = true;
  }
  return {styleDefinitions, textAlignments, rightBorders, leftBorders, topBorders, bottomBorders, backgrounds, breaks, paragraphBreaks, keepNext, keepLines, alignments, indents, spacing, directions, widows, widowControls, tabStops, suppressedLineNumbers, unsnapped, contexts, hyphenation, hangingPunctuation};
}

/** Decode the bounded tab-stop record retained by paragraph style resolution. */
export async function readDocxTabStops(storage: PagedStorage, position: number): Promise<DocxTabStop[]> {
  if (position < 0) return [];
  const count = (await storage.read(position, 1))[0]!;
  const bytes = await storage.read(position + 1, count * 10), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Array.from({length: count}, (_, index) => ({position: view.getFloat64(index * 10) / 20,
    alignment: bytes[index * 10 + 8] === 1 ? "decimal" : bytes[index * 10 + 8] === 2 ? "right" : bytes[index * 10 + 8] === 3 ? "center" : "left",
    leader: bytes[index * 10 + 9] === 1 ? "dot" : bytes[index * 10 + 9] === 2 ? "underscore" : bytes[index * 10 + 9] === 3 ? "hyphen" : bytes[index * 10 + 9] === 4 ? "middleDot" : undefined}));
}
