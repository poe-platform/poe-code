import { docxTableCellBorders } from "./docx-table-cell-borders.js";
import { docxRunHighlight, docxNoteHighlightColors } from "./docx-highlight.js";
import { docxIndent } from "./docx-indent.js";
import { docxLineSpacing } from "./docx-line-spacing.js";
import { docxParagraphSpacing } from "./docx-paragraph-spacing.js";
import { docxRunUnderline, docxRunUnderlineColor } from "./docx-underline.js";
import { docxRunScale, docxRunSize, docxRunSpacing } from "./docx-run-size.js";
import { docxRunColor } from "./docx-color.js";
import { docxCellDirection } from "./docx-cell-direction.js";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";
import { docxTableIndent } from "./docx-table-indent.js";
import { docxCellMargin } from "./docx-cell-lines.js";
import { docxTableBorder, docxTableEdges, type DocxTableBorders } from "./docx-table-borders.js";
import { docxTableCorner, docxHorizontalBand, docxTableLook, docxVerticalBand } from "./docx-table-bands.js";
import { docxTableParagraphProperty, docxTableParagraphRegions } from "./docx-table-paragraph-property.js";
import { docxShading } from "./docx-shading.js";

export async function retainDocxTableProperties(xml: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, context: RetainedSofficeContext, settings?: OfficeXml, defaultCompatibilityMode = 0, pdf = false) {
  const colors = new IntegerTable(storage), sizes = new IntegerTable(storage), fonts = new IntegerTable(storage);
  const inheritedCellBorders = new IntegerTable(storage);
  const cellTopMargins = new IntegerTable(storage);
  const cellBottomMargins = new IntegerTable(storage);
  const cellAlignments = new IntegerTable(storage);
  const doubleStrikes = new IntegerTable(storage);
  const scales = new IntegerTable(storage);
  const spacings = new IntegerTable(storage);
  const highlights = new IntegerTable(storage);
  const underlines = new IntegerTable(storage);
  const shadows = new IntegerTable(storage);
  const imprints = new IntegerTable(storage);
  const directions = new IntegerTable(storage), bidiVisuals = new IntegerTable(storage);
  const emphases = new IntegerTable(storage);
  const runShadings = new IntegerTable(storage);
  const verticalAligns = new IntegerTable(storage);
  const borders = new IntegerTable(storage), bolds = new IntegerTable(storage), italics = new IntegerTable(storage), smallCaps = new IntegerTable(storage), caps = new IntegerTable(storage), strikes = new IntegerTable(storage), outlines = new IntegerTable(storage);
  const embosses = new IntegerTable(storage);
  const alignments = new IntegerTable(storage), paragraphAlignments = new IntegerTable(storage);
  const paragraphTabStops = new IntegerTable(storage);
  const paragraphLeftIndents = new IntegerTable(storage), paragraphFirstLineIndents = new IntegerTable(storage);
  const cellLeftMargins = new IntegerTable(storage);
  const cellRightMargins = new IntegerTable(storage);
  const paragraphHangingIndents = new IntegerTable(storage);
  const paragraphRightIndents = new IntegerTable(storage);
  const paragraphBefore = new IntegerTable(storage), paragraphLineSpacing = new IntegerTable(storage), cellMargins = new IntegerTable(storage), paragraphAfterSpacings = new IntegerTable(storage);
  const fills = new IntegerTable(storage), indents = new IntegerTable(storage), names = new SpanMap(storage, context.signal);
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
    if (range.length > 64) throw new Error("Unsupported DOCX table property: oversized attribute");
    let text = "";
    for await (const bytes of owner.xml.value(range, true)) text += new TextDecoder().decode(bytes);
    return text;
  };
  const underlineColor = async (node: OfficeElement | undefined) => {
    if (styles && node) for (const name of ["color", "themeColor", "themeTint", "themeShade"])
      if (await styles.attribute(node, name)) return node;
    return undefined;
  };
  // Editable ODT uses Word's absent-mode default (12); other routes retain their existing origin.
  let compatibilityMode = defaultCompatibilityMode, overrideTableStyleFontSize = false;
  if (settings) for await (const setting of settings.elements(0, settings.count, ["compatSetting"], true)) {
    if (await value(settings, setting, "name") === "compatibilityMode" && await value(settings, setting, "uri") === "http://schemas.microsoft.com/office/word")
      compatibilityMode = Number(await value(settings, setting, "val"));
    if (await value(settings, setting, "name") === "overrideTableStyleFontSizeAndJustification" && await value(settings, setting, "uri") === "http://schemas.microsoft.com/office/word")
      overrideTableStyleFontSize = ["1", "true", "on"].includes(await value(settings, setting, "val") ?? "");
  }
  const leftBorder = async (owner: OfficeXml, group: OfficeElement) => {
    let width: number | undefined;
    for await (const edge of owner.elements(group.open + 1, group.end, ["left", "start"], true)) {
      width = docxTableBorder(await value(owner, edge, "val"), await value(owner, edge, "sz"), await value(owner, edge, "color"))?.width ?? 0;
      if (await owner.name(edge.name) === "start") break;
    }
    return width;
  };
  let count = 0, fallback: OfficeElement | undefined;
  if (styles) for await (const style of styles.elements(0, styles.count, ["style"])) {
    if (await value(styles, style, "type") !== "table") continue;
    const id = await key(styles, style, "styleId");
    if (!id) continue;
    await names.set(id, {position: style.first, size: style.end + 1 - style.first}); count++;
    if (["1", "true", "on"].includes(await value(styles, style, "default") ?? "")) fallback = style;
  }
  const lookup = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    for await (const selector of owner.elements(element.open + 1, element.end, [name], true)) {
      const id = await key(owner, selector, "val"), span = id && await names.get(id);
      if (span && styles) for await (const found of styles.elements(span.position, span.position + span.size, ["style"])) return found;
      break;
    }
    return undefined;
  };
  const shading = async (owner: OfficeXml, element: OfficeElement) => {
    for await (const properties of owner.elements(element.open + 1, element.end, ["tcPr", "tblStylePr"])) {
      if (await owner.name(properties.name) !== "tcPr") continue;
      for await (const shading of owner.elements(properties.open + 1, properties.end, ["shd"], true)) return shading;
    }
    return undefined;
  };
  const toggleProperty = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    for await (const properties of owner.elements(element.open + 1, element.end, ["rPr", "tblStylePr"])) {
      if (await owner.name(properties.name) !== "rPr") continue;
      for await (const property of owner.elements(properties.open + 1, properties.end, [name], true))
        return [undefined, "1", "true", "on"].includes(await value(owner, property, "val"));
    }
    return undefined;
  };
  const runProperty = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    for await (const group of owner.elements(element.open + 1, element.end, ["rPr", "tblStylePr"])) {
      if (await owner.name(group.name) !== "rPr") continue;
      for await (const property of owner.elements(group.open + 1, group.end, [name], true)) {
        if (name === "shd" && await value(owner, property, "val") === "nil" && !await owner.attribute(property, "fill")) return undefined;
        return property;
      }
    }
    return undefined;
  };
  const cellProperty = async (element: OfficeElement, name: string) => {
    if (styles) for await (const group of styles.elements(element.open + 1, element.end, ["tcPr", "tblStylePr"])) {
      if (await styles.name(group.name) !== "tcPr") continue;
      for await (const property of styles.elements(group.open + 1, group.end, [name], true)) return await value(styles, property, "val");
    }
    return undefined;
  };
  const cellMargin = async (element: OfficeElement, side: "left" | "right" | "top" | "bottom") => {
    const logical = side === "left" ? "start" : side === "right" ? "end" : side;
    let margin: string | undefined;
    if (styles) for await (const group of styles.elements(element.open + 1, element.end, ["tcPr", "tblStylePr"])) {
      if (await styles.name(group.name) !== "tcPr") continue;
      for await (const margins of styles.elements(group.open + 1, group.end, ["tcMar"]))
        for await (const edge of styles.elements(margins.open + 1, margins.end, [side, logical], true)) {
          margin = await value(styles, edge, "w") ?? "0";
          if (await styles.name(edge.name) === logical) return margin;
        }
    }
    return margin;
  };
  const paragraphProperty = async (element: OfficeElement, name: string, attribute: string) => {
    if (styles) for await (const group of styles.elements(element.open + 1, element.end, ["pPr", "tblStylePr"])) {
      if (await styles.name(group.name) !== "pPr") continue;
      for await (const property of styles.elements(group.open + 1, group.end, [name], true)) return await value(styles, property, attribute) ?? (name === "jc" ? "" : undefined);
    }
    return undefined;
  };
  let defaultBold: boolean | undefined, defaultItalic: boolean | undefined, defaultSmallCaps: boolean | undefined, defaultCaps: boolean | undefined;
  let defaultFirstLineIndent: string | undefined;
  let defaultLeftIndent: string | undefined;
  let defaultHangingIndent: string | undefined;
  let defaultDoubleStrike: boolean | undefined;
  let defaultRunShading: OfficeElement | undefined;
  let defaultEmphasis: OfficeElement | undefined;
  let defaultVerticalAlign: OfficeElement | undefined;
  let defaultStrike: boolean | undefined;
  let defaultOutline: boolean | undefined;
  let defaultEmboss: boolean | undefined;
  let defaultShadow: boolean | undefined;
  let defaultImprint: boolean | undefined;
  let defaultRightIndent: string | undefined;
  let defaultSize = "20";
  let defaultScale: OfficeElement | undefined;
  let defaultSpacing: OfficeElement | undefined;
  let defaultHighlight: OfficeElement | undefined;
  let defaultUnderline: OfficeElement | undefined;
  let defaultLine: string | undefined, defaultRule: string | undefined;
  let defaultFont: OfficeElement | undefined, defaultColor: OfficeElement | undefined, defaultAlignment: string | undefined, defaultBefore: string | undefined, defaultAfter: string | undefined;
  if (styles) for await (const defaults of styles.elements(0, styles.count, ["docDefaults"])) {
    defaultAlignment = "left";
    for await (const properties of styles.elements(defaults.open + 1, defaults.end, ["rPrDefault", "pPrDefault"])) {
      if (await styles.name(properties.name) === "rPrDefault") {
        defaultColor = await runProperty(styles, properties, "color");
        defaultRunShading = await runProperty(styles, properties, "shd");
        defaultEmphasis = await runProperty(styles, properties, "em");
        defaultVerticalAlign = await runProperty(styles, properties, "vertAlign");
        defaultScale = await runProperty(styles, properties, "w");
        defaultSpacing = await runProperty(styles, properties, "spacing");
        defaultHighlight = await runProperty(styles, properties, "highlight");
        defaultUnderline = await runProperty(styles, properties, "u");
        const size = await runProperty(styles, properties, "sz");
        if (size) defaultSize = await value(styles, size, "val") ?? "";
        defaultFont = await runProperty(styles, properties, "rFonts");
        defaultBold = await toggleProperty(styles, properties, "b");
        defaultDoubleStrike = await toggleProperty(styles, properties, "dstrike");
        defaultShadow = await toggleProperty(styles, properties, "shadow");
        defaultImprint = await toggleProperty(styles, properties, "imprint");
        defaultStrike = await toggleProperty(styles, properties, "strike");
        defaultOutline = await toggleProperty(styles, properties, "outline");
        defaultEmboss = await toggleProperty(styles, properties, "emboss");
        defaultItalic = await toggleProperty(styles, properties, "i");
        defaultSmallCaps = await toggleProperty(styles, properties, "smallCaps");
        defaultCaps = await toggleProperty(styles, properties, "caps");
      }
      else {
        defaultRightIndent = await paragraphProperty(properties, "ind", "end") ?? await paragraphProperty(properties, "ind", "right");
        defaultAlignment = await paragraphProperty(properties, "jc", "val") ?? "left";
        defaultRule = await paragraphProperty(properties, "spacing", "lineRule");
        defaultLine = await paragraphProperty(properties, "spacing", "line") ?? (defaultRule === "auto" ? "240" : undefined);
        defaultFirstLineIndent = await paragraphProperty(properties, "ind", "firstLine");
        defaultLeftIndent = await paragraphProperty(properties, "ind", "left");
        defaultHangingIndent = await paragraphProperty(properties, "ind", "hanging");
        defaultBefore = await paragraphProperty(properties, "spacing", "before");
        defaultAfter = await paragraphProperty(properties, "spacing", "after");
      }
    }
  }
  const shadingFill = async (owner: OfficeXml, shading: OfficeElement) => {
    let themed = false;
    for (const name of ["themeFill", "themeFillTint", "themeFillShade", "themeColor", "themeTint", "themeShade"])
      if (await owner.attribute(shading, name)) themed = true;
    const fill = docxShading(await value(owner, shading, "val"), await value(owner, shading, "fill"), await value(owner, shading, "color"), themed, "cell");
    return fill ? BigInt(Number.parseInt(fill, 16) + 1) : 0n;
  };
  const properties = async (owner: OfficeXml, element: OfficeElement) => {
    const borders: DocxTableBorders = {};
    let indent: number | undefined, alignment: string | undefined, margin: number | undefined, border: number | undefined;
    let bidiVisual: boolean | undefined, look: number | undefined;
    let top: number | undefined, bottom: number | undefined, right: number | undefined;
    for await (const group of owner.elements(element.open + 1, element.end, ["tblPr", "tr", "tblStylePr"], true)) {
      if (await owner.name(group.name) !== "tblPr") break;
      for await (const property of owner.elements(group.open + 1, group.end, ["tblInd", "jc", "tblCellMar", "tblBorders", "tblPrChange", "tblLook", "bidiVisual"], true)) {
        const name = await owner.name(property.name);
        if (name === "tblLook") look = docxTableLook(await value(owner, property, "val"), await value(owner, property, "firstRow"), await value(owner, property, "lastRow"), await value(owner, property, "noHBand"), await value(owner, property, "firstColumn"), await value(owner, property, "lastColumn"), await value(owner, property, "noVBand"));
        if (name === "bidiVisual") bidiVisual = [undefined, "1", "true", "on"].includes(await value(owner, property, "val"));
        if (name === "tblInd") indent = docxTableIndent(await value(owner, property, "w"), await value(owner, property, "type"));
        if (name === "jc") alignment = await value(owner, property, "val");
        if (name === "tblBorders") {
          border = await leftBorder(owner, property);
          for (const edge of docxTableEdges) {
            const alias = edge === "left" ? "start" : edge === "right" ? "end" : edge;
            let selected: OfficeElement | undefined;
            for await (const candidate of owner.elements(property.open + 1, property.end, [edge, alias], true)) {
              selected = candidate;
              if (await owner.name(candidate.name) === alias) break;
            }
            if (selected) borders[edge] = docxTableBorder(await value(owner, selected, "val"), await value(owner, selected, "sz"), await value(owner, selected, "color"));
          }
        }
        if (name === "tblCellMar") for await (const edge of owner.elements(property.open + 1, property.end, ["left", "start"], true)) {
          margin = docxCellMargin(await value(owner, edge, "w"), 0);
          if (await owner.name(edge.name) === "start") break;
        }
        if (name === "tblCellMar") for await (const edge of owner.elements(property.open + 1, property.end, ["right", "end"], true)) {
          right = docxCellMargin(await value(owner, edge, "w"), 0);
          if (await owner.name(edge.name) === "end") break;
        }
        if (name === "tblCellMar") for await (const edge of owner.elements(property.open + 1, property.end, ["top", "bottom"], true)) {
          const margin = docxCellMargin(await value(owner, edge, "w"), 0);
          if (await owner.name(edge.name) === "top") top = margin;
          else bottom = margin;
        }
      }
      break;
    }
    return {indent, alignment, margin, border, borders, top, bottom, right, bidiVisual, look};
  };
  for await (const table of xml.elements(0, xml.count, ["tbl"])) {
    let style = await lookup(xml, table, "tblStyle") ?? fallback;
    let {indent, alignment, margin, border, borders: tableBorders, top, bottom, right, bidiVisual, look} = await properties(xml, table);
    const corners: (OfficeElement | undefined)[] = [];
    const bands: (OfficeElement | undefined)[] = [], columnBands: (OfficeElement | undefined)[] = [];
    const rightIndents: (string | undefined)[] = [], hangingIndents: (string | undefined)[] = [];
    const leftMargins: (string | undefined)[] = [];
    const rightMargins: (string | undefined)[] = [];
    let wholeRightMargin: string | undefined;
    let wholeLeftMargin: string | undefined;
    let wholeHangingIndent: string | undefined;
    let wholeRightIndent: string | undefined;
    let wholeFirstLineIndent: string | undefined;
    let wholeJustification: string | undefined, wholeLeftIndent: string | undefined;
    const justifications: (string | undefined)[] = [], afterSpacings: (string | undefined)[] = [], beforeSpacing: (string | undefined)[] = [];
    const topMargins: (string | undefined)[] = [];
    const bottomMargins: (string | undefined)[] = [];
    const regionalDirections: (string | undefined)[] = [];
    const verticals: (string | undefined)[] = [];
    const tabStops = new Map<number, (OfficeElement | undefined)[]>();
    const inheritTabs = async (node: OfficeElement, region: number) => {
      if (!styles) return;
      for await (const properties of styles.elements(node.open + 1, node.end, ["pPr", "tblStylePr"])) {
        if (await styles.name(properties.name) !== "pPr") continue;
        for await (const tabs of styles.elements(properties.open + 1, properties.end, ["tabs", "pPrChange"])) {
          if (await styles.name(tabs.name) !== "tabs") continue;
          for await (const tab of styles.elements(tabs.open + 1, tabs.end, ["tab"], true)) {
            const position = Number(await value(styles, tab, "pos"));
            if (!tabStops.has(position)) {
              if (tabStops.size >= 64) throw new Error("Unsupported DOCX tab stops: more than 64 stops");
              tabStops.set(position, []);
            }
            tabStops.get(position)![region] ??= tab;
          }
        }
      }
    };
    const leftIndents: (string | undefined)[] = [], firstLineIndents: (string | undefined)[] = [];
    const lines: (string | undefined)[] = [], lineRules: (string | undefined)[] = [];
    let bold: boolean | undefined;
    const regionalBolds: (boolean | undefined)[] = [];
    let italic: boolean | undefined;
    let smallCapsProperty: boolean | undefined;
    let capsProperty: boolean | undefined;
    const italicRegions: (boolean | undefined)[] = [];
    const smallCapsRegions: (boolean | undefined)[] = [];
    const capsRegions: (boolean | undefined)[] = [];
    let doubleStrike: boolean | undefined;
    const regionalDoubleStrikes: (boolean | undefined)[] = [];
    let shadow: boolean | undefined;
    let imprint: boolean | undefined;
    const regionalShadows: (boolean | undefined)[] = [];
    const regionalImprints: (boolean | undefined)[] = [];
    let runShading: OfficeElement | undefined;
    const regionalRunShadings: (OfficeElement | undefined)[] = [];
    let emphasis: OfficeElement | undefined;
    const regionalEmphasis: (OfficeElement | undefined)[] = [];
    let verticalAlign: OfficeElement | undefined;
    const regionalVerticalAligns: (OfficeElement | undefined)[] = [];
    let strike: boolean | undefined;
    let outline: boolean | undefined;
    let emboss: boolean | undefined;
    const regionalStrikes: (boolean | undefined)[] = [];
    const regionalOutlines: (boolean | undefined)[] = [];
    const regionalEmbosses: (boolean | undefined)[] = [];
    let color: OfficeElement | undefined;
    const regionalColors: (OfficeElement | undefined)[] = [];
    let size: string | undefined;
    const regionalSizes: (string | undefined)[] = [];
    let horizontalScale: OfficeElement | undefined;
    const regionalScales: (OfficeElement | undefined)[] = [];
    let characterSpacing: OfficeElement | undefined;
    let highlight: OfficeElement | undefined;
    const regionalSpacings: (OfficeElement | undefined)[] = [];
    const regionalHighlights: (OfficeElement | undefined)[] = [];
    let underline: OfficeElement | undefined;
    const regionalUnderlines: (OfficeElement | undefined)[] = [];
    const regionalUnderlineColors: (OfficeElement | undefined)[] = [];
    let wholeUnderlineColor: OfficeElement | undefined;
    let font: OfficeElement | undefined;
    const regionalFonts: ((OfficeElement | undefined)[] | undefined)[] = [];
    const regionalBorders: (import("./odp-cell-borders.js").OdpCellBorders | undefined)[] = [];
    let fill: OfficeElement | undefined, firstRowShading: OfficeElement | undefined, lastRowShading: OfficeElement | undefined, firstColumnShading: OfficeElement | undefined, lastColumnShading: OfficeElement | undefined;
    for (let visited = 0; style && styles; visited++) {
      context.signal.throwIfAborted();
      if (visited >= count) throw new Error("Invalid DOCX style inheritance cycle");
      // Seed this style before consulting its parent; conditional colors inherit separately.
      color ??= await runProperty(styles, style, "color") ?? defaultColor;
      if (size === undefined) {
        // Each table style includes its own default size before parent inheritance.
        const property = await runProperty(styles, style, "sz");
        size = property ? await value(styles, property, "val") ?? "" : defaultSize;
      }
      horizontalScale ??= await runProperty(styles, style, "w") ?? defaultScale;
      characterSpacing ??= await runProperty(styles, style, "spacing") ?? defaultSpacing;
      highlight ??= await runProperty(styles, style, "highlight") ?? defaultHighlight;
      underline ??= await runProperty(styles, style, "u") ?? defaultUnderline;
      wholeUnderlineColor ??= await underlineColor(await runProperty(styles, style, "u")) ?? await underlineColor(defaultUnderline);
      // Document defaults seed each style before its parent is inherited.
      font ??= await runProperty(styles, style, "rFonts") ?? defaultFont;
      wholeLeftMargin ??= await cellMargin(style, "left");
      wholeRightMargin ??= await cellMargin(style, "right");
      fill ??= await shading(styles, style);
      bold ??= await toggleProperty(styles, style, "b") ?? defaultBold;
      italic ??= await toggleProperty(styles, style, "i") ?? defaultItalic;
      smallCapsProperty ??= await toggleProperty(styles, style, "smallCaps") ?? defaultSmallCaps;
      capsProperty ??= await toggleProperty(styles, style, "caps") ?? defaultCaps;
      doubleStrike ??= await toggleProperty(styles, style, "dstrike") ?? defaultDoubleStrike;
      shadow ??= await toggleProperty(styles, style, "shadow") ?? defaultShadow;
      imprint ??= await toggleProperty(styles, style, "imprint") ?? defaultImprint;
      runShading ??= await runProperty(styles, style, "shd") ?? defaultRunShading;
      emphasis ??= await runProperty(styles, style, "em") ?? defaultEmphasis;
      verticalAlign ??= await runProperty(styles, style, "vertAlign") ?? defaultVerticalAlign;
      strike ??= await toggleProperty(styles, style, "strike") ?? defaultStrike;
      outline ??= await toggleProperty(styles, style, "outline") ?? defaultOutline;
      emboss ??= await toggleProperty(styles, style, "emboss") ?? defaultEmboss;
      for await (const conditional of styles.elements(style.open + 1, style.end, ["tblStylePr"])) {
        const type = await value(styles, conditional, "type");
        const region = docxTableParagraphRegions.indexOf(type ?? "");
        if (region >= 0) await inheritTabs(conditional, region);
        if (region >= 0) {
          italicRegions[region] ??= await toggleProperty(styles, conditional, "i");
          smallCapsRegions[region] ??= await toggleProperty(styles, conditional, "smallCaps");
          capsRegions[region] ??= await toggleProperty(styles, conditional, "caps");
          topMargins[region] ??= await cellMargin(conditional, "top");
          bottomMargins[region] ??= await cellMargin(conditional, "bottom");
          regionalDirections[region] ??= await cellProperty(conditional, "textDirection");
          verticals[region] ??= await cellProperty(conditional, "vAlign");
          leftMargins[region] ??= await cellMargin(conditional, "left");
          rightMargins[region] ??= await cellMargin(conditional, "right");
          leftIndents[region] ??= await paragraphProperty(conditional, "ind", "left");
          firstLineIndents[region] ??= await paragraphProperty(conditional, "ind", "firstLine");
          const rule = await paragraphProperty(conditional, "spacing", "lineRule");
          lines[region] ??= await paragraphProperty(conditional, "spacing", "line") ?? (rule === "auto" ? "240" : undefined);
          lineRules[region] ??= rule;
        }
        if (region >= 0 && beforeSpacing[region] === undefined) {
          const before = await paragraphProperty(conditional, "spacing", "before");
          if (before !== undefined) beforeSpacing[region] = before;
        }
        if (region >= 0) hangingIndents[region] ??= await paragraphProperty(conditional, "ind", "hanging");
        if (region >= 0) rightIndents[region] ??= await paragraphProperty(conditional, "ind", "end") ?? await paragraphProperty(conditional, "ind", "right");
        if (region >= 0) afterSpacings[region] ??= await paragraphProperty(conditional, "spacing", "after");
        if (region >= 0 && justifications[region] === undefined) {
          const alignment = await paragraphProperty(conditional, "jc", "val");
          if (alignment !== undefined) justifications[region] = alignment;
        }
        if (region >= 0) regionalColors[region] ??= await runProperty(styles, conditional, "color");
        if (region >= 0) regionalScales[region] ??= await runProperty(styles, conditional, "w");
        if (region >= 0) regionalSpacings[region] ??= await runProperty(styles, conditional, "spacing");
        if (region >= 0) regionalHighlights[region] ??= await runProperty(styles, conditional, "highlight");
        if (region >= 0) {
          const property = await runProperty(styles, conditional, "u");
          regionalUnderlines[region] ??= property;
          regionalUnderlineColors[region] ??= await underlineColor(property);
        }
        if (region >= 0) {
          const fonts = await runProperty(styles, conditional, "rFonts");
          if (fonts) for (const [slot, name] of ["ascii", "hAnsi"].entries()) {
            if (await styles.attribute(fonts, name) || await styles.attribute(fonts, name + "Theme"))
              (regionalFonts[region] ??= [])[slot] ??= fonts;
          }
        }
        if (region >= 0) regionalBolds[region] ??= await toggleProperty(styles, conditional, "b");
        if (region >= 0) regionalDoubleStrikes[region] ??= await toggleProperty(styles, conditional, "dstrike");
        if (region >= 0) regionalShadows[region] ??= await toggleProperty(styles, conditional, "shadow");
        if (region >= 0) regionalImprints[region] ??= await toggleProperty(styles, conditional, "imprint");
        if (region >= 0) regionalRunShadings[region] ??= await runProperty(styles, conditional, "shd");
        if (region >= 0) regionalEmphasis[region] ??= await runProperty(styles, conditional, "em");
        if (region >= 0) regionalVerticalAligns[region] ??= await runProperty(styles, conditional, "vertAlign");
        if (region >= 0) regionalStrikes[region] ??= await toggleProperty(styles, conditional, "strike");
        if (region >= 0) regionalOutlines[region] ??= await toggleProperty(styles, conditional, "outline");
        if (region >= 0) regionalEmbosses[region] ??= await toggleProperty(styles, conditional, "emboss");
        if (region >= 0 && regionalSizes[region] === undefined) {
          const property = await runProperty(styles, conditional, "sz");
          if (property) regionalSizes[region] = await value(styles, property, "val") ?? "";
        }
        if (type === "firstRow") firstRowShading ??= await shading(styles, conditional);
        if (region > 0) {
          const regionBorders = regionalBorders[region] ??= {};
          for await (const properties of styles.elements(conditional.open + 1, conditional.end, ["tcPr"], true))
            for await (const group of styles.elements(properties.open + 1, properties.end, ["tcBorders"], true))
              for (const side of ["top", "right", "bottom", "left"] as const) {
                if (Object.hasOwn(regionBorders, side)) continue;
                const logical = side === "left" ? "start" : side === "right" ? "end" : side;
                for await (const edge of styles.elements(group.open + 1, group.end, [side, logical], true)) {
                  const style = await value(styles, edge, "val");
                  if (style !== "single" && style !== "dotted" && style !== "dashed" && style !== "double" && style !== "nil" && style !== "none") throw new Error("Unsupported DOCX cell border style");
                  regionBorders[side] = docxTableBorder(style, await value(styles, edge, "sz"), await value(styles, edge, "color")) ?? null;
                  if (await styles.name(edge.name) === logical) break;
                }
              }
        }
        if (type === "lastRow") lastRowShading ??= await shading(styles, conditional);
        if (type === "firstCol") firstColumnShading ??= await shading(styles, conditional);
        if (type === "lastCol") lastColumnShading ??= await shading(styles, conditional);
        const band = ["band1Horz", "band2Horz"].indexOf(type ?? "");
        if (band >= 0) bands[band] ??= await shading(styles, conditional);
        const corner = ["nwCell", "neCell", "swCell", "seCell"].indexOf(type ?? "");
        if (corner >= 0) corners[corner] ??= await shading(styles, conditional);
        const columnBand = ["band1Vert", "band2Vert"].indexOf(type ?? "");
        if (columnBand >= 0) columnBands[columnBand] ??= await shading(styles, conditional);
      }
      topMargins[0] ??= await cellMargin(style, "top");
      bottomMargins[0] ??= await cellMargin(style, "bottom");
      verticals[0] ??= await cellProperty(style, "vAlign");
      // Seed each style before parent inheritance; conditional properties inherit separately.
      wholeLeftIndent ??= await paragraphProperty(style, "ind", "left") ?? defaultLeftIndent;
      await inheritTabs(style, 0);
      wholeFirstLineIndent ??= await paragraphProperty(style, "ind", "firstLine") ?? defaultFirstLineIndent;
      const rule = await paragraphProperty(style, "spacing", "lineRule");
      // Seed each style before composing its parent; conditional properties stay authored.
      lines[0] ??= await paragraphProperty(style, "spacing", "line") ?? (rule === "auto" ? "240" : undefined) ?? defaultLine;
      lineRules[0] ??= rule ?? defaultRule;
      if (beforeSpacing[0] === undefined) {
        // Each table style includes document defaults before inheriting its parent.
        const before = await paragraphProperty(style, "spacing", "before") ?? defaultBefore;
        if (before !== undefined) beforeSpacing[0] = before;
      }
      wholeHangingIndent ??= await paragraphProperty(style, "ind", "hanging") ?? defaultHangingIndent;
      wholeRightIndent ??= await paragraphProperty(style, "ind", "end") ?? await paragraphProperty(style, "ind", "right") ?? defaultRightIndent;
      // Document defaults seed each table style before its parent is inherited.
      afterSpacings[0] ??= await paragraphProperty(style, "spacing", "after") ?? defaultAfter;
      wholeJustification ??= await paragraphProperty(style, "jc", "val") ?? defaultAlignment;
      regionalDirections[0] ??= await cellProperty(style, "textDirection");
      const inherited = await properties(styles, style);
      indent ??= inherited.indent; alignment ??= inherited.alignment;
      margin ??= inherited.margin; border ??= inherited.border;
      top ??= inherited.top; bottom ??= inherited.bottom;
      right ??= inherited.right; bidiVisual ??= inherited.bidiVisual; look ??= inherited.look;
      tableBorders = {...inherited.borders, ...tableBorders};
      style = await lookup(styles, style, "basedOn");
    }
    look ??= 0x4a0;
    const firstRow = (look & 0x20) !== 0, lastRow = (look & 0x40) !== 0;
    const firstColumn = (look & 0x80) !== 0, lastColumn = (look & 0x100) !== 0;
    if (wholeLeftMargin !== undefined) leftMargins[0] ??= wholeLeftMargin;
    if (wholeRightMargin !== undefined) rightMargins[0] ??= wholeRightMargin;
    if (wholeLeftIndent !== undefined) leftIndents[0] ??= wholeLeftIndent;
    if (wholeFirstLineIndent !== undefined) firstLineIndents[0] ??= wholeFirstLineIndent;
    if (wholeRightIndent !== undefined) rightIndents[0] ??= wholeRightIndent;
    if (wholeHangingIndent !== undefined) hangingIndents[0] ??= wholeHangingIndent;
    if (italic !== undefined) italicRegions[0] ??= italic;
    if (smallCapsProperty !== undefined) smallCapsRegions[0] ??= smallCapsProperty;
    if (capsProperty !== undefined) capsRegions[0] ??= capsProperty;
    if (doubleStrike !== undefined) regionalDoubleStrikes[0] ??= doubleStrike;
    if (shadow !== undefined) regionalShadows[0] ??= shadow;
    if (imprint !== undefined) regionalImprints[0] ??= imprint;
    if (runShading) regionalRunShadings[0] ??= runShading;
    if (emphasis) regionalEmphasis[0] ??= emphasis;
    if (verticalAlign) regionalVerticalAligns[0] ??= verticalAlign;
    if (strike !== undefined) regionalStrikes[0] ??= strike;
    if (horizontalScale !== undefined) regionalScales[0] ??= horizontalScale;
    if (characterSpacing !== undefined) regionalSpacings[0] ??= characterSpacing;
    if (highlight !== undefined) regionalHighlights[0] ??= highlight;
    if (outline !== undefined) regionalOutlines[0] ??= outline;
    if (emboss !== undefined) regionalEmbosses[0] ??= emboss;
    if (wholeJustification !== undefined) justifications[0] ??= wholeJustification;
    if (font !== undefined) for (let slot = 0; slot < 2; slot++) (regionalFonts[0] ??= [])[slot] ??= font;
    const fontSlots = [0, 1].map(slot => regionalFonts.map(fonts => fonts?.[slot]));
    if (bold !== undefined) regionalBolds[0] ??= bold;
    if (color !== undefined) regionalColors[0] ??= color;
    if (underline !== undefined) regionalUnderlines[0] ??= underline;
    regionalUnderlineColors[0] ??= wholeUnderlineColor;
    if (size !== undefined) regionalSizes[0] ??= size;
    if (fill && styles) await fills.set(BigInt(table.first), await shadingFill(styles, fill));
    if ((tabStops.size || regionalBorders.length || bottomMargins.length || topMargins.length || verticals.length || regionalDirections.length || rightMargins.length || leftMargins.length || regionalHighlights.length || regionalScales.length || regionalSpacings.length || regionalDoubleStrikes.length || regionalShadows.length || regionalImprints.length || regionalEmbosses.length || regionalOutlines.length || regionalRunShadings.length || regionalEmphasis.length || regionalVerticalAligns.length || regionalStrikes.length || capsRegions.length || smallCapsRegions.length || italicRegions.length || firstLineIndents.length || hangingIndents.length || rightIndents.length || leftIndents.length || justifications.length || lines.length || lineRules.length || beforeSpacing.length || afterSpacings.length || regionalUnderlines.length || regionalFonts.length || regionalSizes.length || regionalColors.length || regionalBolds.length || firstRowShading || lastRow && lastRowShading || firstColumn && firstColumnShading || lastColumn && lastColumnShading || bands.length || columnBands.length || corners.length) && styles) {
      const rows = xml.elements(table.open + 1, table.end, ["tr"]);
      const bandFills: bigint[] = [], columnFills: bigint[] = [], cornerFills: bigint[] = [];
      let index = 0, firstRowFill: bigint | undefined, firstColumnFill: bigint | undefined, lastColumnFill: bigint | undefined;
      for (let current = await rows.next(); !current.done;) {
        const row = current.value, next = await rows.next();
        let header = false;
        // Writer's implicit header mask applies only between the first and last rows.
        if (index > 0 && !next.done) for await (const group of xml.elements(row.open + 1, row.end, ["trPr", "tc"], true)) {
          if (await xml.name(group.name) !== "trPr") break;
          for await (const property of xml.elements(group.open + 1, group.end, ["tblHeader"], true))
            header = [undefined, "1", "true", "on"].includes(await value(xml, property, "val"));
        }
        if (tabStops.size || regionalBorders.length || regionalHighlights.length || regionalScales.length || regionalSpacings.length || regionalDoubleStrikes.length || regionalShadows.length || regionalImprints.length || regionalEmbosses.length || regionalOutlines.length || regionalRunShadings.length || regionalEmphasis.length || regionalVerticalAligns.length || regionalStrikes.length || regionalUnderlines.length || regionalFonts.length || capsRegions.length || smallCapsRegions.length || italicRegions.length || regionalSizes.length || regionalColors.length || regionalBolds.length || bottomMargins.length || topMargins.length || verticals.length || regionalDirections.length || rightMargins.length || leftMargins.length || firstLineIndents.length || hangingIndents.length || rightIndents.length || leftIndents.length || justifications.length || lines.length || lineRules.length || beforeSpacing.length || afterSpacings.length) {
          const cells = xml.elements(row.open + 1, row.end, ["tc"]);
          let column = 0;
          for (let current = await cells.next(); !current.done; column++) {
            const cell = current.value, following = await cells.next();
            const selectedBorders = docxTableCellBorders(regionalBorders, look, index, !!next.done, header, column, !!following.done);
            if (Object.keys(selectedBorders).length) {
              const paint = new TextEncoder().encode(JSON.stringify(selectedBorders));
              await inheritedCellBorders.set(BigInt(cell.first * 2), BigInt(await storage.append(paint)));
              await inheritedCellBorders.set(BigInt(cell.first * 2 + 1), BigInt(paint.length));
            }
            const selectedDoubleStrike = docxTableParagraphProperty(regionalDoubleStrikes, look, index, !!next.done, header, column, !!following.done);
            const selectedShadow = docxTableParagraphProperty(regionalShadows, look, index, !!next.done, header, column, !!following.done);
            const selectedImprint = docxTableParagraphProperty(regionalImprints, look, index, !!next.done, header, column, !!following.done);
            const selectedRunShading = docxTableParagraphProperty(regionalRunShadings, look, index, !!next.done, header, column, !!following.done);
            let runBackground: bigint | undefined;
            if (selectedRunShading) {
              const kind = await value(styles, selectedRunShading, "val") ?? "clear";
              const color = await value(styles, selectedRunShading, kind === "solid" ? "color" : "fill") ?? "auto";
              runBackground = ["clear", "solid", "nil"].includes(kind) && !(kind !== "solid" && color === "auto")
                ? BigInt(parseInt(docxRunColor(color, false)!, 16) + 1) : 0n;
            }
            const selectedEmphasis = docxTableParagraphProperty(regionalEmphasis, look, index, !!next.done, header, column, !!following.done);
            const emphasisKind = selectedEmphasis ? BigInt(Math.max(0, ["none", "dot", "circle", "comma", "underDot"].indexOf(await value(styles, selectedEmphasis, "val") ?? ""))) : undefined;
            const selectedVerticalAlign = docxTableParagraphProperty(regionalVerticalAligns, look, index, !!next.done, header, column, !!following.done);
            const script = selectedVerticalAlign && await value(styles, selectedVerticalAlign, "val");
            const selectedStrike = docxTableParagraphProperty(regionalStrikes, look, index, !!next.done, header, column, !!following.done);
            const selectedScale = docxTableParagraphProperty(regionalScales, look, index, !!next.done, header, column, !!following.done);
            const scale = selectedScale ? BigInt(docxRunScale(await value(styles, selectedScale, "val") ?? "")) : undefined;
            const selectedSpacing = docxTableParagraphProperty(regionalSpacings, look, index, !!next.done, header, column, !!following.done);
            const selectedHighlight = docxTableParagraphProperty(regionalHighlights, look, index, !!next.done, header, column, !!following.done);
            const tracking = selectedSpacing ? BigInt(docxRunSpacing(await value(styles, selectedSpacing, "val") ?? "") + 2147483648) : undefined;
            const selectedOutline = docxTableParagraphProperty(regionalOutlines, look, index, !!next.done, header, column, !!following.done);
            const selectedEmboss = docxTableParagraphProperty(regionalEmbosses, look, index, !!next.done, header, column, !!following.done);
            const selectedItalic = docxTableParagraphProperty(italicRegions, look, index, !!next.done, header, column, !!following.done);
            const selectedSmallCaps = docxTableParagraphProperty(smallCapsRegions, look, index, !!next.done, header, column, !!following.done);
            const selectedCaps = docxTableParagraphProperty(capsRegions, look, index, !!next.done, header, column, !!following.done);
            const topMargin = docxTableParagraphProperty(topMargins, look, index, !!next.done, header, column, !!following.done);
            const bottomMargin = docxTableParagraphProperty(bottomMargins, look, index, !!next.done, header, column, !!following.done);
            if (topMargin !== undefined) await cellTopMargins.set(BigInt(cell.first), BigInt(Math.round(docxCellMargin(topMargin, top ?? 0) * 20)));
            if (bottomMargin !== undefined) await cellBottomMargins.set(BigInt(cell.first), BigInt(Math.round(docxCellMargin(bottomMargin, bottom ?? 0) * 20)));
            const direction = docxTableParagraphProperty(regionalDirections, look, index, !!next.done, header, column, !!following.done);
            if (direction !== undefined) {
              const normalized = docxCellDirection(direction);
              await directions.set(BigInt(cell.first), normalized === "tbRl" ? 1n : normalized === "btLr" ? 2n : 0n);
            }
            const vertical = docxTableParagraphProperty(verticals, look, index, !!next.done, header, column, !!following.done);
            if (vertical !== undefined) await cellAlignments.set(BigInt(cell.first), vertical === "center" ? 1n : vertical === "bottom" ? 2n : 0n);
            const leftMargin = docxTableParagraphProperty(leftMargins, look, index, !!next.done, header, column, !!following.done);
            if (leftMargin !== undefined) {
              docxCellMargin(leftMargin, 5.4);
              await cellLeftMargins.set(BigInt(cell.first), BigInt(leftMargin));
            }
            const rightMargin = docxTableParagraphProperty(rightMargins, look, index, !!next.done, header, column, !!following.done);
            if (rightMargin !== undefined) {
              docxCellMargin(rightMargin, 5.4);
              await cellRightMargins.set(BigInt(cell.first), BigInt(rightMargin));
            }
            const selectedColor = docxTableParagraphProperty(regionalColors, look, index, !!next.done, header, column, !!following.done);
            let paint: bigint | undefined;
            if (selectedColor) {
              let themed = false;
              for (const name of ["themeColor", "themeTint", "themeShade"])
                if (await styles.attribute(selectedColor, name)) themed = true;
              const color = await value(styles, selectedColor, "val");
              paint = color === "auto" ? 0x1000001n : BigInt(parseInt(docxRunColor(color, themed)!, 16) + 1);
            }
            const selectedFonts = fontSlots.map(regions => docxTableParagraphProperty(regions, look, index, !!next.done, header, column, !!following.done));
            const selectedUnderline = docxTableParagraphProperty(regionalUnderlines, look, index, !!next.done, header, column, !!following.done);
            let underlinePaint: bigint | undefined;
            if (selectedUnderline) {
              const kind = docxRunUnderline(await value(styles, selectedUnderline, "val"));
              const paint = docxTableParagraphProperty(regionalUnderlineColors, look, index, !!next.done, header, column, !!following.done);
              let themed = false;
              for (const name of ["themeColor", "themeTint", "themeShade"])
                if (paint && await styles.attribute(paint, name)) themed = true;
              // Disabled underlines still supply paint to a stronger paragraph kind.
              const color = docxRunUnderlineColor(paint ? await value(styles, paint, "color") : undefined, themed, pdf);
              underlinePaint = BigInt(kind) << 25n | (color === undefined ? 0n : BigInt(parseInt(color, 16) + 1));
            }
            const selectedBold = docxTableParagraphProperty(regionalBolds, look, index, !!next.done, header, column, !!following.done);
            const selectedSize = docxTableParagraphProperty(regionalSizes, look, index, !!next.done, header, column, !!following.done);
            const halfPoints = selectedSize === undefined ? undefined : BigInt(docxRunSize(selectedSize) * 2);
            const selectedTabs = [...tabStops.values()].map(values => docxTableParagraphProperty(values, look, index, !!next.done, header, column, !!following.done)).filter((tab): tab is OfficeElement => tab !== undefined);
            let tabPosition: number | undefined;
            if (selectedTabs.length) {
              const bytes = new Uint8Array(1 + selectedTabs.length * 8), view = new DataView(bytes.buffer);
              bytes[0] = selectedTabs.length;
              selectedTabs.forEach((tab, index) => view.setFloat64(1 + index * 8, tab.first));
              tabPosition = await storage.append(bytes);
            }
            const firstLineIndent = docxTableParagraphProperty(firstLineIndents, look, index, !!next.done, header, column, !!following.done);
            if (firstLineIndent !== undefined) docxIndent(undefined, firstLineIndent);
            const leftIndent = docxTableParagraphProperty(leftIndents, look, index, !!next.done, header, column, !!following.done);
            let indentPosition: number | undefined;
            if (leftIndent !== undefined) {
              docxIndent(leftIndent);
              const bytes = new Uint8Array(8);
              new DataView(bytes.buffer).setFloat64(0, Number(leftIndent));
              indentPosition = await storage.append(bytes);
            }
            const hangingIndent = docxTableParagraphProperty(hangingIndents, look, index, !!next.done, header, column, !!following.done);
            const rightIndent = docxTableParagraphProperty(rightIndents, look, index, !!next.done, header, column, !!following.done);
            const alignment = docxTableParagraphProperty(justifications, look, index, !!next.done, header, column, !!following.done);
            const before = docxParagraphSpacing(docxTableParagraphProperty(beforeSpacing, look, index, !!next.done, header, column, !!following.done));
            const after = docxParagraphSpacing(docxTableParagraphProperty(afterSpacings, look, index, !!next.done, header, column, !!following.done));
            const line = docxTableParagraphProperty(lines, look, index, !!next.done, header, column, !!following.done);
            const rule = docxTableParagraphProperty(lineRules, look, index, !!next.done, header, column, !!following.done);
            const resolvedLine = line !== undefined || rule !== undefined ? docxLineSpacing(line ?? "240", rule) : undefined;
            if (tabPosition !== undefined || emphasisKind !== undefined || selectedEmboss !== undefined || runBackground !== undefined || selectedHighlight || scale !== undefined || tracking !== undefined || selectedVerticalAlign || selectedDoubleStrike !== undefined || selectedShadow !== undefined || selectedStrike !== undefined || underlinePaint !== undefined || selectedFonts.some(Boolean) || selectedCaps !== undefined || selectedSmallCaps !== undefined || selectedItalic !== undefined || halfPoints !== undefined || paint !== undefined || selectedBold !== undefined || firstLineIndent !== undefined || indentPosition !== undefined || hangingIndent !== undefined || rightIndent !== undefined || alignment !== undefined || before !== undefined || after !== undefined || resolvedLine) for await (const paragraph of xml.elements(cell.open + 1, cell.end, ["p", "tbl"])) {
              if (await xml.name(paragraph.name) !== "p") continue;
              for (const [slot, font] of selectedFonts.entries())
                if (font) await fonts.set(BigInt(paragraph.first * 2 + slot), BigInt(font.first));
              if (underlinePaint !== undefined) await underlines.set(BigInt(paragraph.name.start), underlinePaint);
              if (paint !== undefined) await colors.set(BigInt(paragraph.name.start), paint);
              if (selectedDoubleStrike !== undefined) await doubleStrikes.set(BigInt(paragraph.name.start), selectedDoubleStrike ? 2n : 1n);
              if (selectedShadow !== undefined) await shadows.set(BigInt(paragraph.name.start), selectedShadow ? 2n : 1n);
              if (selectedImprint !== undefined) await imprints.set(BigInt(paragraph.name.start), selectedImprint ? 2n : 1n);
              if (runBackground !== undefined) await runShadings.set(BigInt(paragraph.name.start), runBackground);
              if (emphasisKind !== undefined) await emphases.set(BigInt(paragraph.name.start), emphasisKind);
              if (selectedVerticalAlign) await verticalAligns.set(BigInt(paragraph.name.start), script === "superscript" ? 1n : script === "subscript" ? 2n : 0n);
              if (selectedStrike !== undefined) await strikes.set(BigInt(paragraph.name.start), selectedStrike ? 2n : 1n);
              // Run-property palette indices start at 1; none is an explicit 0.
              if (selectedHighlight) {
                const color = docxRunHighlight(await value(styles, selectedHighlight, "val"));
                await highlights.set(BigInt(paragraph.name.start), color ? BigInt(Object.values(docxNoteHighlightColors).indexOf(color) + 1) : 0n);
              }
              if (scale !== undefined) await scales.set(BigInt(paragraph.name.start), scale);
              if (tracking !== undefined) await spacings.set(BigInt(paragraph.name.start), tracking);
              if (selectedOutline !== undefined) await outlines.set(BigInt(paragraph.name.start), selectedOutline ? 2n : 1n);
              if (selectedEmboss !== undefined) await embosses.set(BigInt(paragraph.name.start), selectedEmboss ? 2n : 1n);
              if (selectedItalic !== undefined) await italics.set(BigInt(paragraph.name.start), selectedItalic ? 2n : 1n);
              if (selectedSmallCaps !== undefined) await smallCaps.set(BigInt(paragraph.name.start), selectedSmallCaps ? 2n : 1n);
              if (selectedCaps !== undefined) await caps.set(BigInt(paragraph.name.start), selectedCaps ? 2n : 1n);
              if (selectedBold !== undefined) await bolds.set(BigInt(paragraph.name.start), selectedBold ? 2n : 1n);
              if (halfPoints !== undefined) await sizes.set(BigInt(paragraph.name.start), halfPoints);
              if (tabPosition !== undefined) await paragraphTabStops.set(BigInt(paragraph.first), BigInt(tabPosition));
              if (firstLineIndent !== undefined) await paragraphFirstLineIndents.set(BigInt(paragraph.first), BigInt(firstLineIndent));
              if (indentPosition !== undefined) await paragraphLeftIndents.set(BigInt(paragraph.first), BigInt(indentPosition));
              if (hangingIndent !== undefined) await paragraphHangingIndents.set(BigInt(paragraph.first), BigInt(Math.round(-docxIndent(undefined, undefined, hangingIndent).firstLine * 20)));
              if (rightIndent !== undefined) await paragraphRightIndents.set(BigInt(paragraph.first), BigInt(Math.round(docxIndent(undefined, undefined, undefined, rightIndent).right! * 20)));
              if (alignment !== undefined) await paragraphAlignments.set(BigInt(paragraph.first), alignment === "center" ? 1n : alignment === "right" ? 2n : alignment === "both" ? 3n : 0n);
              if (before !== undefined) await paragraphBefore.set(BigInt(paragraph.first), BigInt(Math.round(before * 20)));
              if (line !== undefined) await paragraphLineSpacing.set(BigInt(paragraph.first) * 2n, BigInt(resolvedLine!.line));
              if (rule !== undefined) await paragraphLineSpacing.set(BigInt(paragraph.first) * 2n + 1n, rule === "exact" ? 1n : rule === "atLeast" ? 2n : 0n);
              if (after !== undefined) await paragraphAfterSpacings.set(BigInt(paragraph.first), BigInt(Math.round(after * 20)));
            }
            current = following;
          }
        }
        const band = docxHorizontalBand(look, index, !!next.done, header);
        if (index > 0 && next.done && lastRow && lastRowShading) {
          await fills.set(BigInt(row.first), await shadingFill(styles, lastRowShading));
        } else if ((index === 0 ? firstRow : header) && firstRowShading) {
          firstRowFill ??= await shadingFill(styles, firstRowShading);
          await fills.set(BigInt(row.first), firstRowFill);
        } else {
          if (bands[band]) {
            bandFills[band] ??= await shadingFill(styles, bands[band]!);
            await fills.set(BigInt(row.first), bandFills[band]!);
          }
          if (columnBands.length || firstColumn && firstColumnShading || lastColumn && lastColumnShading) {
            const cells = xml.elements(row.open + 1, row.end, ["tc"]);
            let column = 0;
            for (let current = await cells.next(); !current.done; column++) {
              const cell = current.value, next = await cells.next();
              const band = docxVerticalBand(look, column, !!next.done);
              // Writer treats a one-cell row as the first column, even with a grid span.
              if (column === 0 && firstColumn && firstColumnShading) {
                firstColumnFill ??= await shadingFill(styles, firstColumnShading);
                await fills.set(BigInt(cell.first), firstColumnFill);
              } else if (column > 0 && next.done && lastColumn && lastColumnShading) {
                lastColumnFill ??= await shadingFill(styles, lastColumnShading);
                await fills.set(BigInt(cell.first), lastColumnFill);
              } else if (columnBands[band]) {
                columnFills[band] ??= await shadingFill(styles, columnBands[band]!);
                await fills.set(BigInt(cell.first), columnFills[band]!);
              }
              current = next;
            }
          }
        }
        if (corners.length) {
          const cells = xml.elements(row.open + 1, row.end, ["tc"]);
          let column = 0;
          for (let current = await cells.next(); !current.done; column++) {
            const cell = current.value, following = await cells.next();
            const corner = docxTableCorner(!!(index === 0 ? firstRow : header), !!(index > 0 && next.done && lastRow), !!(column === 0 && firstColumn), !!(column > 0 && following.done && lastColumn));
            if (corners[corner]) {
              cornerFills[corner] ??= await shadingFill(styles, corners[corner]!);
              await fills.set(BigInt(cell.first), cornerFills[corner]!);
            }
            current = following;
          }
        }
        index++; current = next;
      }
    }
    let firstExceptionRow = true;
    // Row exceptions seed each cell, after style borders and before direct tcBorders.
    for await (const row of xml.elements(table.open + 1, table.end, ["tr"], true)) {
      for await (const properties of xml.elements(row.open + 1, row.end, ["tblPrEx", "tc"], true)) {
        if (await xml.name(properties.name) === "tc") break;
        for await (const group of xml.elements(properties.open + 1, properties.end, ["tblBorders"], true)) {
          tableBorders.rowExceptions ??= {left: tableBorders.left?.width ?? 0, right: tableBorders.right?.width ?? 0};
          const edges: import("./odp-cell-borders.js").OdpCellBorders = {};
          for (const side of ["top", "right", "bottom", "left"] as const) {
            const logical = side === "left" ? "start" : side === "right" ? "end" : side;
            for await (const edge of xml.elements(group.open + 1, group.end, [side, logical], true)) {
              const style = await value(xml, edge, "val");
              if (style !== "single" && style !== "dotted" && style !== "dashed" && style !== "double" && style !== "nil" && style !== "none") throw new Error("Unsupported DOCX cell border style");
              edges[side] = docxTableBorder(style, await value(xml, edge, "sz"), await value(xml, edge, "color")) ?? null;
              if (await xml.name(edge.name) === logical) break;
            }
          }
          let firstCell = true;
          for await (const cell of xml.elements(row.open + 1, row.end, ["tc"], true)) {
            const position = await inheritedCellBorders.get(BigInt(cell.first * 2));
            const size = await inheritedCellBorders.get(BigInt(cell.first * 2 + 1));
            const inherited: import("./odp-cell-borders.js").OdpCellBorders = size ? JSON.parse(new TextDecoder().decode(await storage.read(Number(position), Number(size)))) : {};
            const resolved = {...inherited, ...edges};
            if (firstExceptionRow && firstCell) for (const side of ["left", "right"] as const)
              tableBorders.rowExceptions[side] = (resolved[side] === undefined ? tableBorders[side] : resolved[side])?.width ?? 0;
            const paint = new TextEncoder().encode(JSON.stringify(resolved));
            await inheritedCellBorders.set(BigInt(cell.first * 2), BigInt(await storage.append(paint)));
            await inheritedCellBorders.set(BigInt(cell.first * 2 + 1), BigInt(paint.length));
            firstCell = false;
          }
        }
      }
      firstExceptionRow = false;
    }

    if (top !== undefined || bottom !== undefined || margin !== undefined || right !== undefined) {
      const bytes = new Uint8Array(32), view = new DataView(bytes.buffer);
      view.setFloat64(0, top ?? 0); view.setFloat64(8, bottom ?? 0);
      view.setFloat64(16, margin ?? 5.4); view.setFloat64(24, right ?? 5.4);
      await cellMargins.set(BigInt(table.first), BigInt(await storage.append(bytes)));
    }
    if (bidiVisual) await bidiVisuals.set(BigInt(table.first), 1n);
    const paint = new TextEncoder().encode(JSON.stringify(tableBorders));
    await borders.set(BigInt(table.first * 2), BigInt(await storage.append(paint)));
    await borders.set(BigInt(table.first * 2 + 1), BigInt(paint.length));
    // Only the first cell can override the table's left border for its origin.
    for await (const row of xml.elements(table.open + 1, table.end, ["tr"])) {
      for await (const properties of xml.elements(row.open + 1, row.end, ["tblPrEx", "tc"], true)) {
        if (await xml.name(properties.name) === "tc") break;
        for await (const group of xml.elements(properties.open + 1, properties.end, ["tblBorders"], true))
          border = await leftBorder(xml, group) ?? border;
      }
      for await (const cell of xml.elements(row.open + 1, row.end, ["tc"])) {
        for await (const group of xml.elements(cell.open + 1, cell.end, ["tcPr", "p", "tbl"], true)) {
          if (await xml.name(group.name) !== "tcPr") break;
          for await (const borders of xml.elements(group.open + 1, group.end, ["tcBorders"]))
            border = await leftBorder(xml, borders) ?? border;
        }
        break;
      }
      break;
    }
    // Writer rounds the default 0.19 cm border distance to whole layout twips.
    const halfBorder = (border ?? 0) / 2;
    indent = (indent ?? 0) + (compatibilityMode > 0 && compatibilityMode <= 14 ? -Math.max(margin ?? Math.round(190 * 1440 / 2540) / 20, halfBorder) : halfBorder);
    if (alignment === "center" || alignment === "right") await alignments.set(BigInt(table.first), alignment === "center" ? 1n : 2n);
    if (indent && alignment !== "center" && alignment !== "right" && alignment !== "end") {
      const bytes = new Uint8Array(8);
      new DataView(bytes.buffer).setFloat64(0, indent);
      await indents.set(BigInt(table.first), BigInt(await storage.append(bytes)));
    }
  }
  return {paragraphTabStops, emphases, runShadings, scales, highlights, spacings, shadows, imprints, inheritedCellBorders, cellBottomMargins, cellTopMargins, cellAlignments, cellRightMargins, cellLeftMargins, paragraphHangingIndents, paragraphRightIndents, doubleStrikes, outlines, embosses, strikes, italics, smallCaps, caps, verticalAligns, paragraphFirstLineIndents, paragraphLeftIndents, paragraphLineSpacing, paragraphBefore, paragraphAfterSpacings, paragraphAlignments, underlines, fonts, sizes, overrideTableStyleFontSize, bolds, colors, fills, indents, alignments, borders, cellMargins, directions, bidiVisuals};
}
