import { docxTableCellBorders } from "./docx-table-cell-borders.js";
import { docxUnderlinePaint, inheritDocxUnderline } from "./docx-underline.js";
import type { OdpCellBorders } from "./odp-cell-borders.js";
import type { XmlElement } from "@poe-code/safe-fs/xml";
import { docxTableIndent } from "./docx-table-indent.js";
import { docxCellMargin } from "./docx-cell-lines.js";
import { docxTableBorder, docxTableEdges, type DocxTableBorders } from "./docx-table-borders.js";
import { docxTableCorner, docxHorizontalBand, docxTableLook, docxVerticalBand } from "./docx-table-bands.js";
import { docxTableParagraphProperty, docxTableParagraphRegions } from "./docx-table-paragraph-property.js";
import { docxShading } from "./docx-shading.js";

export function docxTableProperties(styles: XmlElement | undefined, compatibilityMode = 0) {
  const child = (node: XmlElement | undefined, name: string) => node?.children.find(entry => entry.localName === name);
  const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(entry => entry.localName === name)?.value;
  const marginWidth = (edge: XmlElement | undefined) => edge ? attribute(edge, "w") ?? "0" : undefined;
  const runShadingProperty = (properties: XmlElement | undefined) => {
    const shading = child(properties, "shd");
    // A style's bare nil supplies no background property; explicit auto still resets.
    return attribute(shading, "val") === "nil" && attribute(shading, "fill") === undefined ? undefined : shading;
  };
  const defaults = child(styles, "docDefaults");
  const defaultRightIndent = attribute(child(child(child(defaults, "pPrDefault"), "pPr"), "ind"), "end") ?? attribute(child(child(child(defaults, "pPrDefault"), "pPr"), "ind"), "right");
  const defaultFirstLineIndent = attribute(child(child(child(defaults, "pPrDefault"), "pPr"), "ind"), "firstLine");
  const defaultAlignment = defaults ? attribute(child(child(child(defaults, "pPrDefault"), "pPr"), "jc"), "val") ?? "left" : undefined;
  const defaultLeftIndent = attribute(child(child(child(defaults, "pPrDefault"), "pPr"), "ind"), "left");
  const defaultBefore = attribute(child(child(child(child(styles, "docDefaults"), "pPrDefault"), "pPr"), "spacing"), "before");
  const defaultSpacing = child(child(child(defaults, "pPrDefault"), "pPr"), "spacing");
  const defaultRule = attribute(defaultSpacing, "lineRule");
  const defaultLine = attribute(defaultSpacing, "line") ?? (defaultRule === "auto" ? "240" : undefined);
  const defaultSize = child(child(child(child(styles, "docDefaults"), "rPrDefault"), "rPr"), "sz");
  const defaultColor = child(child(child(child(styles, "docDefaults"), "rPrDefault"), "rPr"), "color");
  const definitions = new Map<string, XmlElement>();
  let fallback: XmlElement | undefined;
  for (const style of styles?.children ?? []) {
    if (style.localName !== "style" || attribute(style, "type") !== "table") continue;
    const id = attribute(style, "styleId");
    if (id !== undefined) definitions.set(id, style);
    if (["1", "true", "on"].includes(attribute(style, "default") ?? "")) fallback = style;
  }
  return (table: XmlElement) => {
    const properties = child(table, "tblPr");
    let bidiVisual = child(properties, "bidiVisual");
    let indentation = child(properties, "tblInd"), alignment = attribute(child(properties, "jc"), "val");
    let margin = child(child(properties, "tblCellMar"), "start") ?? child(child(properties, "tblCellMar"), "left");
    let right = child(child(properties, "tblCellMar"), "end") ?? child(child(properties, "tblCellMar"), "right");
    let border = child(child(properties, "tblBorders"), "start") ?? child(child(properties, "tblBorders"), "left");
    let top = child(child(properties, "tblCellMar"), "top"), bottom = child(child(properties, "tblCellMar"), "bottom");
    const borders: DocxTableBorders = {};
    const resolveBorders = (properties: XmlElement | undefined) => {
      for (const edge of docxTableEdges) {
        if (Object.hasOwn(borders, edge)) continue;
        const group = child(properties, "tblBorders");
        const property = child(group, edge === "left" ? "start" : edge === "right" ? "end" : edge) ?? child(group, edge);
        if (property) borders[edge] = docxTableBorder(attribute(property, "val"), attribute(property, "sz"), attribute(property, "color"));
      }
    };
    resolveBorders(properties);
    let fill: string | undefined, resolvedFill = false;
    let bold: XmlElement | undefined;
    const regionalBolds: (XmlElement | undefined)[] = [];
    let italic: XmlElement | undefined;
    let smallCapsProperty: XmlElement | undefined;
    let capsProperty: XmlElement | undefined;
    const italicRegions: (boolean | undefined)[] = [];
    const smallCapsRegions: (boolean | undefined)[] = [];
    const capsRegions: (boolean | undefined)[] = [];
    let doubleStrike: XmlElement | undefined;
    const regionalDoubleStrikes: (XmlElement | undefined)[] = [];
    let hidden: XmlElement | undefined;
    const regionalHidden: (XmlElement | undefined)[] = [];
    let shadow: XmlElement | undefined;
    let imprint: XmlElement | undefined;
    const regionalShadows: (XmlElement | undefined)[] = [];
    const regionalImprints: (XmlElement | undefined)[] = [];
    let runShading: XmlElement | undefined;
    const regionalRunShadings: (XmlElement | undefined)[] = [];
    let emphasis: XmlElement | undefined;
    const regionalEmphasis: (XmlElement | undefined)[] = [];
    let verticalAlign: XmlElement | undefined;
    const regionalVerticalAligns: (XmlElement | undefined)[] = [];
    let strike: XmlElement | undefined;
    let outline: XmlElement | undefined;
    let emboss: XmlElement | undefined;
    const regionalStrikes: (XmlElement | undefined)[] = [];
    const regionalOutlines: (XmlElement | undefined)[] = [];
    const regionalEmbosses: (XmlElement | undefined)[] = [];
    let color: XmlElement | undefined;
    const regionalColors: (XmlElement | undefined)[] = [];
    let size: string | undefined;
    const regionalSizes: (string | undefined)[] = [];
    let horizontalScale: XmlElement | undefined;
    const regionalScales: (XmlElement | undefined)[] = [];
    let characterSpacing: XmlElement | undefined;
    let highlight: XmlElement | undefined;
    const regionalSpacings: (XmlElement | undefined)[] = [];
    const regionalHighlights: (XmlElement | undefined)[] = [];
    let underline: XmlElement | undefined;
    const regionalUnderlines: (XmlElement | undefined)[] = [];
    const regionalUnderlineColors: (XmlElement | undefined)[] = [];
    let underlineColor: XmlElement | undefined;
    let font: XmlElement | undefined;
    const regionalFonts: ((XmlElement | undefined)[] | undefined)[] = [];
    const regionalBorders: (OdpCellBorders | undefined)[] = [];
    let firstRowShading: XmlElement | undefined, lastRowShading: XmlElement | undefined, firstColumnShading: XmlElement | undefined, lastColumnShading: XmlElement | undefined, look = child(properties, "tblLook");
    const corners: (XmlElement | undefined)[] = [];
    const bands: (XmlElement | undefined)[] = [], columnBands: (XmlElement | undefined)[] = [];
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
    const tabStops = new Map<number, (XmlElement | undefined)[]>();
    const inheritTabs = (node: XmlElement, region: number) => {
      for (const tab of child(child(node, "pPr"), "tabs")?.children ?? []) {
        if (tab.localName !== "tab") continue;
        const position = Number(attribute(tab, "pos"));
        if (!tabStops.has(position)) {
          if (tabStops.size >= 64) throw new Error("Unsupported DOCX tab stops: more than 64 stops");
          tabStops.set(position, []);
        }
        tabStops.get(position)![region] ??= tab;
      }
    };
    const leftIndents: (string | undefined)[] = [], firstLineIndents: (string | undefined)[] = [];
    const topMargins: (string | undefined)[] = [];
    const bottomMargins: (string | undefined)[] = [];
    const verticals: (string | undefined)[] = [];
    const lines: (string | undefined)[] = [], lineRules: (string | undefined)[] = [];
    const directions: (string | undefined)[] = [];
    let style = definitions.get(attribute(child(child(table, "tblPr"), "tblStyle"), "val") ?? "") ?? fallback;
    for (let visited = 0; style; visited++) {
      if (visited >= definitions.size) throw new Error("Invalid DOCX style inheritance cycle");
      for (const conditional of style.children.filter(entry => entry.localName === "tblStylePr")) {
        const region = docxTableParagraphRegions.indexOf(attribute(conditional, "type") ?? "");
        if (region >= 0) inheritTabs(conditional, region);
        if (region > 0) {
          const regionBorders = regionalBorders[region] ??= {};
          const group = child(child(conditional, "tcPr"), "tcBorders");
          for (const side of ["top", "right", "bottom", "left"] as const) {
            if (Object.hasOwn(regionBorders, side)) continue;
            const edge = child(group, side === "left" ? "start" : side === "right" ? "end" : side) ?? child(group, side);
            if (edge) {
              const style = attribute(edge, "val");
              if (style !== "single" && style !== "dotted" && style !== "dashed" && style !== "double" && style !== "nil" && style !== "none") throw new Error("Unsupported DOCX cell border style");
              regionBorders[side] = docxTableBorder(style, attribute(edge, "sz"), attribute(edge, "color")) ?? null;
            }
          }
        }
        if (region >= 0) regionalColors[region] ??= child(child(conditional, "rPr"), "color");
        if (region >= 0) regionalScales[region] ??= child(child(conditional, "rPr"), "w");
        if (region >= 0) regionalSpacings[region] ??= child(child(conditional, "rPr"), "spacing");
        if (region >= 0) regionalHighlights[region] ??= child(child(conditional, "rPr"), "highlight");
        if (region >= 0) {
          const property = child(child(conditional, "rPr"), "u");
          regionalUnderlines[region] ??= property;
          regionalUnderlineColors[region] ??= docxUnderlinePaint(property);
        }
        if (region >= 0) {
          const fonts = child(child(conditional, "rPr"), "rFonts");
          for (const [slot, name] of ["ascii", "hAnsi"].entries()) {
            if (attribute(fonts, name) !== undefined || attribute(fonts, name + "Theme") !== undefined)
              (regionalFonts[region] ??= [])[slot] ??= fonts;
          }
        }
        if (region >= 0) regionalBolds[region] ??= child(child(conditional, "rPr"), "b");
        if (region >= 0) regionalDoubleStrikes[region] ??= child(child(conditional, "rPr"), "dstrike");
        if (region >= 0) regionalHidden[region] ??= child(child(conditional, "rPr"), "vanish");
        if (region >= 0) regionalShadows[region] ??= child(child(conditional, "rPr"), "shadow");
        if (region >= 0) regionalImprints[region] ??= child(child(conditional, "rPr"), "imprint");
        if (region >= 0) regionalRunShadings[region] ??= runShadingProperty(child(conditional, "rPr"));
        if (region >= 0) regionalEmphasis[region] ??= child(child(conditional, "rPr"), "em");
        if (region >= 0) regionalVerticalAligns[region] ??= child(child(conditional, "rPr"), "vertAlign");
        if (region >= 0) regionalStrikes[region] ??= child(child(conditional, "rPr"), "strike");
        if (region >= 0) regionalOutlines[region] ??= child(child(conditional, "rPr"), "outline");
        if (region >= 0) regionalEmbosses[region] ??= child(child(conditional, "rPr"), "emboss");
        const conditionalSize = child(child(conditional, "rPr"), "sz");
        if (region >= 0 && conditionalSize) regionalSizes[region] ??= attribute(conditionalSize, "val") ?? "";
        const margins = child(child(conditional, "tcPr"), "tcMar");
        if (region >= 0) leftMargins[region] ??= marginWidth(child(margins, "start") ?? child(margins, "left"));
        if (region >= 0) rightMargins[region] ??= marginWidth(child(margins, "end") ?? child(margins, "right"));
        if (region >= 0) hangingIndents[region] ??= attribute(child(child(conditional, "pPr"), "ind"), "hanging");
        if (region >= 0) rightIndents[region] ??= attribute(child(child(conditional, "pPr"), "ind"), "end") ?? attribute(child(child(conditional, "pPr"), "ind"), "right");
        if (region >= 0) {
          const property = child(child(conditional, "rPr"), "i");
          if (property) italicRegions[region] ??= [undefined, "1", "true", "on"].includes(attribute(property, "val"));
          const smallCapsProperty = child(child(conditional, "rPr"), "smallCaps");
          const capsProperty = child(child(conditional, "rPr"), "caps");
          if (smallCapsProperty) smallCapsRegions[region] ??= [undefined, "1", "true", "on"].includes(attribute(smallCapsProperty, "val"));
          if (capsProperty) capsRegions[region] ??= [undefined, "1", "true", "on"].includes(attribute(capsProperty, "val"));
          topMargins[region] ??= marginWidth(child(child(child(conditional, "tcPr"), "tcMar"), "top"));
          bottomMargins[region] ??= marginWidth(child(child(child(conditional, "tcPr"), "tcMar"), "bottom"));
          directions[region] ??= attribute(child(child(conditional, "tcPr"), "textDirection"), "val");
          verticals[region] ??= attribute(child(child(conditional, "tcPr"), "vAlign"), "val");
          leftIndents[region] ??= attribute(child(child(conditional, "pPr"), "ind"), "left");
          firstLineIndents[region] ??= attribute(child(child(conditional, "pPr"), "ind"), "firstLine");
          const spacing = child(child(conditional, "pPr"), "spacing"), rule = attribute(spacing, "lineRule");
          beforeSpacing[region] ??= attribute(spacing, "before");
          lines[region] ??= attribute(spacing, "line") ?? (rule === "auto" ? "240" : undefined);
          lineRules[region] ??= rule;
        }
        if (region >= 0) afterSpacings[region] ??= attribute(child(child(conditional, "pPr"), "spacing"), "after");
        const justification = child(child(conditional, "pPr"), "jc");
        if (region >= 0 && justification) justifications[region] ??= attribute(justification, "val") ?? "";
        const band = ["band1Horz", "band2Horz"].indexOf(attribute(conditional, "type") ?? "");
        if (band >= 0) bands[band] ??= child(child(conditional, "tcPr"), "shd");
        const corner = ["nwCell", "neCell", "swCell", "seCell"].indexOf(attribute(conditional, "type") ?? "");
        if (corner >= 0) corners[corner] ??= child(child(conditional, "tcPr"), "shd");
        const columnBand = ["band1Vert", "band2Vert"].indexOf(attribute(conditional, "type") ?? "");
        if (columnBand >= 0) columnBands[columnBand] ??= child(child(conditional, "tcPr"), "shd");
      }
      topMargins[0] ??= marginWidth(child(child(child(style, "tcPr"), "tcMar"), "top"));
      bottomMargins[0] ??= marginWidth(child(child(child(style, "tcPr"), "tcMar"), "bottom"));
      verticals[0] ??= attribute(child(child(style, "tcPr"), "vAlign"), "val");
      // Seed each style before parent inheritance; conditional properties inherit separately.
      wholeLeftIndent ??= attribute(child(child(style, "pPr"), "ind"), "left") ?? defaultLeftIndent;
      inheritTabs(style, 0);
      wholeFirstLineIndent ??= attribute(child(child(style, "pPr"), "ind"), "firstLine") ?? defaultFirstLineIndent;
      wholeHangingIndent ??= attribute(child(child(style, "pPr"), "ind"), "hanging")
        ?? attribute(child(child(child(defaults, "pPrDefault"), "pPr"), "ind"), "hanging");
      wholeRightIndent ??= attribute(child(child(style, "pPr"), "ind"), "end") ?? attribute(child(child(style, "pPr"), "ind"), "right") ?? defaultRightIndent;
      const spacing = child(child(style, "pPr"), "spacing"), rule = attribute(spacing, "lineRule");
      // Each table style includes document defaults before inheriting its parent.
      beforeSpacing[0] ??= attribute(spacing, "before") ?? defaultBefore;
      lines[0] ??= attribute(spacing, "line") ?? (rule === "auto" ? "240" : undefined) ?? defaultLine;
      lineRules[0] ??= rule ?? defaultRule;
      // Document defaults seed each table style before its parent is inherited.
      afterSpacings[0] ??= attribute(spacing, "after")
        ?? attribute(child(child(child(child(styles, "docDefaults"), "pPrDefault"), "pPr"), "spacing"), "after");
      const justification = child(child(style, "pPr"), "jc");
      wholeJustification ??= justification ? attribute(justification, "val") ?? "" : defaultAlignment;
      // Document defaults belong to each table style before parent inheritance.
      horizontalScale ??= child(child(style, "rPr"), "w") ?? child(child(child(defaults, "rPrDefault"), "rPr"), "w");
      characterSpacing ??= child(child(style, "rPr"), "spacing") ?? child(child(child(defaults, "rPrDefault"), "rPr"), "spacing");
      highlight ??= child(child(style, "rPr"), "highlight") ?? child(child(child(defaults, "rPrDefault"), "rPr"), "highlight");
      underline ??= child(child(style, "rPr"), "u") ?? child(child(child(child(styles, "docDefaults"), "rPrDefault"), "rPr"), "u");
      underlineColor ??= docxUnderlinePaint(child(child(style, "rPr"), "u")) ?? docxUnderlinePaint(child(child(child(child(styles, "docDefaults"), "rPrDefault"), "rPr"), "u"));
      bold ??= child(child(style, "rPr"), "b") ?? child(child(child(child(styles, "docDefaults"), "rPrDefault"), "rPr"), "b");
      italic ??= child(child(style, "rPr"), "i") ?? child(child(child(child(styles, "docDefaults"), "rPrDefault"), "rPr"), "i");
      smallCapsProperty ??= child(child(style, "rPr"), "smallCaps") ?? child(child(child(child(styles, "docDefaults"), "rPrDefault"), "rPr"), "smallCaps");
      capsProperty ??= child(child(style, "rPr"), "caps") ?? child(child(child(child(styles, "docDefaults"), "rPrDefault"), "rPr"), "caps");
      doubleStrike ??= child(child(style, "rPr"), "dstrike") ?? child(child(child(defaults, "rPrDefault"), "rPr"), "dstrike");
      hidden ??= child(child(style, "rPr"), "vanish") ?? child(child(child(defaults, "rPrDefault"), "rPr"), "vanish");
      shadow ??= child(child(style, "rPr"), "shadow") ?? child(child(child(defaults, "rPrDefault"), "rPr"), "shadow");
      imprint ??= child(child(style, "rPr"), "imprint") ?? child(child(child(defaults, "rPrDefault"), "rPr"), "imprint");
      runShading ??= runShadingProperty(child(style, "rPr")) ?? runShadingProperty(child(child(defaults, "rPrDefault"), "rPr"));
      emphasis ??= child(child(style, "rPr"), "em") ?? child(child(child(defaults, "rPrDefault"), "rPr"), "em");
      verticalAlign ??= child(child(style, "rPr"), "vertAlign") ?? child(child(child(defaults, "rPrDefault"), "rPr"), "vertAlign");
      strike ??= child(child(style, "rPr"), "strike") ?? child(child(child(child(styles, "docDefaults"), "rPrDefault"), "rPr"), "strike");
      outline ??= child(child(style, "rPr"), "outline") ?? child(child(child(child(styles, "docDefaults"), "rPrDefault"), "rPr"), "outline");
      emboss ??= child(child(style, "rPr"), "emboss") ?? child(child(child(child(styles, "docDefaults"), "rPrDefault"), "rPr"), "emboss");
      // Document defaults seed each style before its parent is inherited.
      font ??= child(child(style, "rPr"), "rFonts") ?? child(child(child(child(styles, "docDefaults"), "rPrDefault"), "rPr"), "rFonts");
      if (size === undefined) {
        // Each table style includes its own default size before parent inheritance.
        const property = child(child(style, "rPr"), "sz") ?? defaultSize;
        size = property ? attribute(property, "val") ?? "" : "20";
      }
      // Seed this style before consulting its parent; conditional colors inherit separately.
      color ??= child(child(style, "rPr"), "color") ?? defaultColor;
      const margins = child(child(style, "tcPr"), "tcMar");
      wholeLeftMargin ??= marginWidth(child(margins, "start") ?? child(margins, "left"));
      wholeRightMargin ??= marginWidth(child(margins, "end") ?? child(margins, "right"));
      directions[0] ??= attribute(child(child(style, "tcPr"), "textDirection"), "val");
      const shading = child(child(style, "tcPr"), "shd");
      if (!resolvedFill && shading) { fill = docxShading(attribute(shading, "val"), attribute(shading, "fill"), attribute(shading, "color"),
        ["themeFill", "themeFillTint", "themeFillShade", "themeColor", "themeTint", "themeShade"].some(name => attribute(shading, name) !== undefined), "cell"); resolvedFill = true; }
      firstRowShading ??= child(child(style.children.find(entry => entry.localName === "tblStylePr" && attribute(entry, "type") === "firstRow"), "tcPr"), "shd");
      lastRowShading ??= child(child(style.children.find(entry => entry.localName === "tblStylePr" && attribute(entry, "type") === "lastRow"), "tcPr"), "shd");
      firstColumnShading ??= child(child(style.children.find(entry => entry.localName === "tblStylePr" && attribute(entry, "type") === "firstCol"), "tcPr"), "shd");
      lastColumnShading ??= child(child(style.children.find(entry => entry.localName === "tblStylePr" && attribute(entry, "type") === "lastCol"), "tcPr"), "shd");
      indentation ??= child(child(style, "tblPr"), "tblInd");
      alignment ??= attribute(child(child(style, "tblPr"), "jc"), "val");
      const inherited = child(style, "tblPr");
      look ??= child(inherited, "tblLook");
      resolveBorders(inherited);
      bidiVisual ??= child(inherited, "bidiVisual");
      margin ??= child(child(inherited, "tblCellMar"), "start") ?? child(child(inherited, "tblCellMar"), "left");
      right ??= child(child(inherited, "tblCellMar"), "end") ?? child(child(inherited, "tblCellMar"), "right");
      border ??= child(child(inherited, "tblBorders"), "start") ?? child(child(inherited, "tblBorders"), "left");
      top ??= child(child(inherited, "tblCellMar"), "top");
      bottom ??= child(child(inherited, "tblCellMar"), "bottom");
      style = definitions.get(attribute(child(style, "basedOn"), "val") ?? "");
    }
    if (wholeLeftMargin !== undefined) leftMargins[0] ??= wholeLeftMargin;
    if (wholeRightMargin !== undefined) rightMargins[0] ??= wholeRightMargin;
    if (wholeLeftIndent !== undefined) leftIndents[0] ??= wholeLeftIndent;
    if (wholeFirstLineIndent !== undefined) firstLineIndents[0] ??= wholeFirstLineIndent;
    if (wholeRightIndent !== undefined) rightIndents[0] ??= wholeRightIndent;
    if (wholeHangingIndent !== undefined) hangingIndents[0] ??= wholeHangingIndent;
    if (italic) italicRegions[0] ??= [undefined, "1", "true", "on"].includes(attribute(italic, "val"));
    if (smallCapsProperty) smallCapsRegions[0] ??= [undefined, "1", "true", "on"].includes(attribute(smallCapsProperty, "val"));
    if (capsProperty) capsRegions[0] ??= [undefined, "1", "true", "on"].includes(attribute(capsProperty, "val"));
    if (wholeJustification !== undefined) justifications[0] ??= wholeJustification;
    const mask = docxTableLook(attribute(look, "val"), attribute(look, "firstRow"), attribute(look, "lastRow"), attribute(look, "noHBand"), attribute(look, "firstColumn"), attribute(look, "lastColumn"), attribute(look, "noVBand"));
    const firstRow = (mask & 0x20) !== 0, lastRow = (mask & 0x40) !== 0;
    const firstColumn = (mask & 0x80) !== 0, lastColumn = (mask & 0x100) !== 0;
    const rows = table.children.filter(child => child.localName === "tr");
    if (size !== undefined) regionalSizes[0] ??= size;
    if (bold !== undefined) regionalBolds[0] ??= bold;
    if (color !== undefined) regionalColors[0] ??= color;
    if (underline !== undefined) regionalUnderlines[0] ??= underline;
    regionalUnderlineColors[0] ??= underlineColor;
    const bolds: (boolean | undefined)[][] = [];
    const italics: (boolean | undefined)[][] = [];
    const smallCaps: (boolean | undefined)[][] = [];
    const caps: (boolean | undefined)[][] = [];
    if (doubleStrike !== undefined) regionalDoubleStrikes[0] ??= doubleStrike;
    const doubleStrikes: (XmlElement | undefined)[][] = [];
    if (strike !== undefined) regionalStrikes[0] ??= strike;
    if (outline !== undefined) regionalOutlines[0] ??= outline;
    if (emboss !== undefined) regionalEmbosses[0] ??= emboss;
    if (runShading) regionalRunShadings[0] ??= runShading;
    const runShadings: (XmlElement | undefined)[][] = [];
    if (emphasis) regionalEmphasis[0] ??= emphasis;
    const emphases: (XmlElement | undefined)[][] = [];
    if (verticalAlign) regionalVerticalAligns[0] ??= verticalAlign;
    const verticalAligns: (XmlElement | undefined)[][] = [];
    const strikes: (boolean | undefined)[][] = [];
    const outlines: (boolean | undefined)[][] = [];
    const embosses: (boolean | undefined)[][] = [];
    if (shadow !== undefined) regionalShadows[0] ??= shadow;
    if (hidden !== undefined) regionalHidden[0] ??= hidden;
    const hiddenCells: (boolean | undefined)[][] = [];
    if (imprint !== undefined) regionalImprints[0] ??= imprint;
    const shadows: (boolean | undefined)[][] = [];
    const imprints: (boolean | undefined)[][] = [];
    if (characterSpacing !== undefined) regionalSpacings[0] ??= characterSpacing;
    if (highlight !== undefined) regionalHighlights[0] ??= highlight;
    if (horizontalScale !== undefined) regionalScales[0] ??= horizontalScale;
    const scales: (XmlElement | undefined)[][] = [];
    const spacings: (XmlElement | undefined)[][] = [];
    const highlights: (XmlElement | undefined)[][] = [];
    const underlines: (XmlElement | undefined)[][] = [];
    if (font !== undefined) for (let slot = 0; slot < 2; slot++) (regionalFonts[0] ??= [])[slot] ??= font;
    const fontSlots = [0, 1].map(slot => regionalFonts.map(fonts => fonts?.[slot]));
    const fonts: (XmlElement | undefined)[][] = [];
    const colors: (XmlElement | undefined)[][] = [], sizes: (string | undefined)[][] = [];
    const cellLeftMargins: (number | undefined)[][] = [];
    const cellRightMargins: (number | undefined)[][] = [];
    const paragraphTabStops: XmlElement[][][] = [];
    const paragraphHangingIndents: (string | undefined)[][] = [];
    const paragraphRightIndents: (string | undefined)[][] = [];
    const paragraphAlignments: (string | undefined)[][] = [], paragraphAfterSpacings: (string | undefined)[][] = [], paragraphBefore: (string | undefined)[][] = [];
    const paragraphLeftIndents: (string | undefined)[][] = [], paragraphFirstLineIndents: (string | undefined)[][] = [];
    const cellTopMargins: (string | undefined)[][] = [];
    const cellBottomMargins: (string | undefined)[][] = [];
    const cellDirections: (string | undefined)[][] = [];
    const cellAlignments: (string | undefined)[][] = [];
    const paragraphLineSpacing: (string | undefined)[][][] = [];
    const inheritedCellBorders: OdpCellBorders[][] = [];
    const fills = rows.map((row, index) => {
      const header = child(child(row, "trPr"), "tblHeader");
      const isHeader = !!header && [undefined, "1", "true", "on"].includes(attribute(header, "val"));
      const selected = index === 0 ? firstRow : index < rows.length - 1 && isHeader;
      const rowBorders: OdpCellBorders = {};
      const exceptions = child(child(row, "tblPrEx"), "tblBorders");
      if (exceptions) borders.rowExceptions = {left: 0, right: 0};
      for (const side of ["top", "right", "bottom", "left"] as const) {
        const edge = child(exceptions, side === "left" ? "start" : side === "right" ? "end" : side) ?? child(exceptions, side);
        if (!edge) continue;
        const style = attribute(edge, "val");
        if (style !== "single" && style !== "dotted" && style !== "dashed" && style !== "double" && style !== "nil" && style !== "none") throw new Error("Unsupported DOCX cell border style");
        rowBorders[side] = docxTableBorder(style, attribute(edge, "sz"), attribute(edge, "color")) ?? null;
      }
      const band = docxHorizontalBand(mask, index, index === rows.length - 1, isHeader);
      const rowShading = index > 0 && index === rows.length - 1 && lastRow && lastRowShading ? lastRowShading : selected ? firstRowShading : undefined;
      const cells = row.children.filter(child => child.localName === "tc");
      inheritedCellBorders.push(cells.map((_, column) => ({
        ...docxTableCellBorders(regionalBorders, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1), ...rowBorders
      })));
      runShadings.push(cells.map((_, column) => docxTableParagraphProperty(regionalRunShadings, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      emphases.push(cells.map((_, column) => docxTableParagraphProperty(regionalEmphasis, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      verticalAligns.push(cells.map((_, column) => docxTableParagraphProperty(regionalVerticalAligns, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      scales.push(cells.map((_, column) => docxTableParagraphProperty(regionalScales, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      spacings.push(cells.map((_, column) => docxTableParagraphProperty(regionalSpacings, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      highlights.push(cells.map((_, column) => docxTableParagraphProperty(regionalHighlights, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      underlines.push(cells.map((_, column) => inheritDocxUnderline(
        docxTableParagraphProperty(regionalUnderlines, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1),
        docxTableParagraphProperty(regionalUnderlineColors, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1))));
      fonts.push(cells.map((_, column) => {
        const selected = fontSlots.map(regions => docxTableParagraphProperty(regions, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1));
        const element = selected[0] ?? selected[1];
        // Preserve each slot's literal/theme pair instead of replacing rFonts.
        return element && {...element, attributes: selected.flatMap((fonts, slot) => fonts?.attributes.filter(attribute => [slot === 0 ? "ascii" : "hAnsi", slot === 0 ? "asciiTheme" : "hAnsiTheme"].includes(attribute.localName)) ?? [])};
      }));
      sizes.push(cells.map((_, column) => docxTableParagraphProperty(regionalSizes, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      colors.push(cells.map((_, column) => docxTableParagraphProperty(regionalColors, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      bolds.push(cells.map((_, column) => {
        const selectedBold = docxTableParagraphProperty(regionalBolds, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1);
        return selectedBold ? [undefined, "1", "true", "on"].includes(attribute(selectedBold, "val")) : undefined;
      }));
      doubleStrikes.push(cells.map((_, column) => docxTableParagraphProperty(regionalDoubleStrikes, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      hiddenCells.push(cells.map((_, column) => {
        const selected = docxTableParagraphProperty(regionalHidden, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1);
        return selected ? [undefined, "1", "true", "on"].includes(attribute(selected, "val")) : undefined;
      }));
      shadows.push(cells.map((_, column) => {
        const selectedShadow = docxTableParagraphProperty(regionalShadows, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1);
        return selectedShadow ? [undefined, "1", "true", "on"].includes(attribute(selectedShadow, "val")) : undefined;
      }));
      imprints.push(cells.map((_, column) => {
        const selectedImprint = docxTableParagraphProperty(regionalImprints, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1);
        return selectedImprint ? [undefined, "1", "true", "on"].includes(attribute(selectedImprint, "val")) : undefined;
      }));
      strikes.push(cells.map((_, column) => {
        const selectedStrike = docxTableParagraphProperty(regionalStrikes, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1);
        return selectedStrike ? [undefined, "1", "true", "on"].includes(attribute(selectedStrike, "val")) : undefined;
      }));
      outlines.push(cells.map((_, column) => {
        const selectedOutline = docxTableParagraphProperty(regionalOutlines, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1);
        return selectedOutline ? [undefined, "1", "true", "on"].includes(attribute(selectedOutline, "val")) : undefined;
      }));
      embosses.push(cells.map((_, column) => {
        const selectedEmboss = docxTableParagraphProperty(regionalEmbosses, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1);
        return selectedEmboss ? [undefined, "1", "true", "on"].includes(attribute(selectedEmboss, "val")) : undefined;
      }));
      italics.push(cells.map((_, column) => docxTableParagraphProperty(italicRegions, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      smallCaps.push(cells.map((_, column) => docxTableParagraphProperty(smallCapsRegions, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      caps.push(cells.map((_, column) => docxTableParagraphProperty(capsRegions, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      cellTopMargins.push(cells.map((_, column) => docxTableParagraphProperty(topMargins, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      cellBottomMargins.push(cells.map((_, column) => docxTableParagraphProperty(bottomMargins, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      cellDirections.push(cells.map((_, column) => docxTableParagraphProperty(directions, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      cellAlignments.push(cells.map((_, column) => docxTableParagraphProperty(verticals, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      cellLeftMargins.push(cells.map((_, column) => {
        const value = docxTableParagraphProperty(leftMargins, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1);
        return value === undefined ? undefined : docxCellMargin(value, 5.4);
      }));
      cellRightMargins.push(cells.map((_, column) => {
        const value = docxTableParagraphProperty(rightMargins, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1);
        return value === undefined ? undefined : docxCellMargin(value, 5.4);
      }));
      paragraphTabStops.push(cells.map((_, column) => [...tabStops.values()].map(values => docxTableParagraphProperty(values, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)).filter((tab): tab is XmlElement => tab !== undefined)));
      paragraphFirstLineIndents.push(cells.map((_, column) => docxTableParagraphProperty(firstLineIndents, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      paragraphLeftIndents.push(cells.map((_, column) => docxTableParagraphProperty(leftIndents, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      paragraphHangingIndents.push(cells.map((_, column) => docxTableParagraphProperty(hangingIndents, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      paragraphRightIndents.push(cells.map((_, column) => docxTableParagraphProperty(rightIndents, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      paragraphBefore.push(cells.map((_, column) => docxTableParagraphProperty(beforeSpacing, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      paragraphAfterSpacings.push(cells.map((_, column) => docxTableParagraphProperty(afterSpacings, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      paragraphAlignments.push(cells.map((_, column) => docxTableParagraphProperty(justifications, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1)));
      paragraphLineSpacing.push(cells.map((_, column) => [lines, lineRules].map(values => docxTableParagraphProperty(values, mask, index, index === rows.length - 1, isHeader, column, column === cells.length - 1))));
      return cells.map((_, column) => {
        const corner = docxTableCorner(selected, index > 0 && index === rows.length - 1 && lastRow, column === 0 && firstColumn, column > 0 && column === cells.length - 1 && lastColumn);
        const shading = corners[corner] ?? rowShading ?? (column === 0 && firstColumn ? firstColumnShading : undefined) ?? (column > 0 && column === cells.length - 1 && lastColumn ? lastColumnShading : undefined) ?? columnBands[docxVerticalBand(mask, column, column === cells.length - 1)] ?? bands[band];
        return shading ? docxShading(attribute(shading, "val"), attribute(shading, "fill"), attribute(shading, "color"),
          ["themeFill", "themeFillTint", "themeFillShade", "themeColor", "themeTint", "themeShade"].some(name => attribute(shading, name) !== undefined), "cell") : fill;
      });
    });
    if (borders.rowExceptions) for (const side of ["left", "right"] as const)
      borders.rowExceptions[side] = (inheritedCellBorders[0]?.[0]?.[side] === undefined ? borders[side] : inheritedCellBorders[0]?.[0]?.[side])?.width ?? 0;
    const cell = child(child(table, "tr"), "tc");
    const cellBorders = child(child(cell, "tcPr"), "tcBorders");
    const exceptions = child(child(child(table, "tr"), "tblPrEx"), "tblBorders");
    border = child(exceptions, "start") ?? child(exceptions, "left") ?? border;
    border = child(cellBorders, "start") ?? child(cellBorders, "left") ?? border;
    // Writer rounds the default 0.19 cm border distance to whole layout twips.
    const halfBorder = border ? (docxTableBorder(attribute(border, "val"), attribute(border, "sz"), attribute(border, "color"))?.width ?? 0) / 2 : 0;
    const offset = compatibilityMode > 0 && compatibilityMode <= 14 ? -Math.max(docxCellMargin(marginWidth(margin), Math.round(190 * 1440 / 2540) / 20), halfBorder) : halfBorder;
    return {paragraphTabStops, emphases, scales, hiddenCells, fill, runShadings, highlights, spacings, shadows, imprints, cellDirections, inheritedCellBorders, cellBottomMargins, cellTopMargins, cellAlignments, cellRightMargins, cellLeftMargins, paragraphHangingIndents, paragraphRightIndents, doubleStrikes, outlines, embosses, strikes, italics, smallCaps, caps, verticalAligns, paragraphFirstLineIndents, paragraphLeftIndents, paragraphLineSpacing, paragraphBefore, paragraphAfterSpacings, paragraphAlignments, underlines, fonts, sizes, bolds, colors, fills, borders, bidiVisual: !!bidiVisual && [undefined, "1", "true", "on"].includes(attribute(bidiVisual, "val")), left: docxCellMargin(marginWidth(margin), 5.4), right: docxCellMargin(marginWidth(right), 5.4), top: docxCellMargin(marginWidth(top), 0), bottom: docxCellMargin(marginWidth(bottom), 0),
      indent: alignment === "center" || alignment === "right" || alignment === "end" ? 0 : docxTableIndent(attribute(indentation, "w"), attribute(indentation, "type")) + offset};
  };
}
