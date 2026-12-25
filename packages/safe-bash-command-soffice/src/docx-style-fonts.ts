import { docxNoteAnchorKind } from "./docx-note-style.js";
import { docxShading } from "./docx-shading.js";
import { docxRunBorder } from "./docx-run-border.js";
import { docxNoteHighlight } from "./docx-highlight.js";
import { docxRunColor } from "./docx-color.js";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { docxRunSize, docxRunSpacing, docxRunScale, docxRunPosition } from "./docx-run-size.js";
import { docxRunUnderline, docxRunUnderlineColor, inheritDocxUnderline } from "./docx-underline.js";
import { docxRunStrike } from "./docx-strike.js";

function word(node: XmlElement, name: string): boolean {
  return node.localName === name && ["http://schemas.openxmlformats.org/wordprocessingml/2006/main", "http://purl.oclc.org/ooxml/wordprocessingml/main"].includes(node.namespace);
}
function child(node: XmlElement | undefined, name: string): XmlElement | undefined {
  return node?.children.find(entry => word(entry, name));
}
function attribute(node: XmlElement | undefined, name: string): string | undefined {
  return node?.attributes.find(entry => entry.localName === name && ["http://schemas.openxmlformats.org/wordprocessingml/2006/main", "http://purl.oclc.org/ooxml/wordprocessingml/main"].includes(entry.namespace))?.value;
}
function enabled(node: XmlElement): boolean {
  const value = attribute(node, "val");
  if (word(node, "strike")) return docxRunStrike("strike", value) === true;
  if ([undefined, "1", "true", "on"].includes(value)) return true;
  if (["0", "false", "off"].includes(value!)) return false;
  throw new Error("Invalid DOCX run property on/off value");
}

export function docxStyleFonts(bytes: Uint8Array | undefined, pdf = false, overrideTableStyleFontSize = false) {
  const styles = bytes ? parseXml(new TextDecoder().decode(bytes)) : undefined;
  const definitions = new Map<string, XmlElement>();
  const characterStyles = new Map<XmlElement, number>();
  let defaultStyle: XmlElement | undefined;
  const anchorStyles: {footnote?: XmlElement; endnote?: XmlElement} = {};
  let footnoteStyle: XmlElement | undefined, endnoteStyle: XmlElement | undefined;
  for (const style of styles?.children ?? []) {
    if (!word(style, "style")) continue;
    // PDF character styles must be registered by a nonempty OOXML name.
    if (pdf && attribute(style, "type") === "character" && !attribute(child(style, "name"), "val")) continue;
    const id = attribute(style, "styleId");
    if (id) definitions.set(id, style);
    if (pdf && attribute(style, "type") === "character") {
      characterStyles.set(style, characterStyles.size + 1);
      const name = attribute(child(style, "name"), "val");
      const anchorKind = docxNoteAnchorKind(name);
      if (anchorKind) anchorStyles[anchorKind] = style;
      if (name === "footnote reference" || name === "Footnote Reference") footnoteStyle = style;
      if (name === "endnote reference" || name === "Endnote Reference") endnoteStyle = style;
    }
    if (attribute(style, "type") === "paragraph" && ["1", "true", "on"].includes(attribute(style, "default") ?? "")) defaultStyle = style;
  }
  const runDefaults = child(child(styles, "docDefaults"), "rPrDefault");
  const defaults = child(runDefaults, "rPr");
  const inherit = (style: XmlElement | undefined, name: string, active: boolean, paragraph = false) => {
    let inherited: boolean | undefined;
    for (let count = 0; style; count++) {
      if (count >= definitions.size) throw new Error("Invalid DOCX style inheritance cycle");
      const property = child(child(style, "rPr"), name);
      if (property) {
        const on = enabled(property);
        if (name === "b" || name === "i" || name === "outline" || name === "shadow" || name === "vanish") inherited ??= on;
        else if (on) active = !active;
      }
      style = definitions.get(attribute(child(style, "basedOn"), "val") ?? "");
    }
    // Resolve each chain before applying paragraph overrides and character toggles.
    if (paragraph && (name === "b" || name === "i" || name === "outline" || name === "shadow" || name === "vanish") && inherited !== undefined) return inherited;
    if ((name === "b" || name === "i" || name === "outline" || name === "shadow" || name === "vanish") && inherited === false) return false;
    return inherited ? !active : active;
  };
  const inheritedProperty = (style: XmlElement | undefined, name: string, field?: string): XmlElement | undefined => {
    for (let count = 0; style; count++) {
      if (count >= definitions.size) throw new Error("Invalid DOCX style inheritance cycle");
      const property = child(child(style, "rPr"), name);
      if (property && (!field || attribute(property, field) !== undefined
        || name === "eastAsianLayout" && field === "vert" && attribute(property, "vertCompress") !== undefined)
        && (name !== "highlight" || attribute(style, "type") === "paragraph")
        && (name !== "shd" || attribute(property, "val") !== "nil" || attribute(property, "fill") !== undefined)) return property;
      style = definitions.get(attribute(child(style, "basedOn"), "val") ?? "");
    }
    return undefined;
  };
  const footnoteUnderline = inheritedProperty(footnoteStyle, "u"), endnoteUnderline = inheritedProperty(endnoteStyle, "u");
  const noteAnchorUnderlines = {
    footnoteReference: child(child(anchorStyles.footnote, "rPr"), "u"),
    endnoteReference: child(child(anchorStyles.endnote, "rPr"), "u")
  };
  const noteAnchorSizes = {
    footnoteReference: child(child(anchorStyles.footnote, "rPr"), "sz"),
    endnoteReference: child(child(anchorStyles.endnote, "rPr"), "sz")
  };
  const noteAnchorColors = {
    footnoteReference: child(child(anchorStyles.footnote, "rPr"), "color"),
    endnoteReference: child(child(anchorStyles.endnote, "rPr"), "color")
  };
  const footnoteBold = child(child(anchorStyles.footnote, "rPr"), "b"), endnoteBold = child(child(anchorStyles.endnote, "rPr"), "b");
  const noteAnchorBolds = {
    footnoteReference: footnoteBold ? enabled(footnoteBold) : undefined,
    endnoteReference: endnoteBold ? enabled(endnoteBold) : undefined
  };
  const footnoteItalic = child(child(anchorStyles.footnote, "rPr"), "i"), endnoteItalic = child(child(anchorStyles.endnote, "rPr"), "i");
  const noteAnchorItalics = {
    footnoteReference: footnoteItalic ? enabled(footnoteItalic) : undefined,
    endnoteReference: endnoteItalic ? enabled(endnoteItalic) : undefined
  };
  const footnoteStrike = child(child(anchorStyles.footnote, "rPr"), "strike"), endnoteStrike = child(child(anchorStyles.endnote, "rPr"), "strike");
  const noteAnchorStrikes = {
    footnoteReference: footnoteStrike ? enabled(footnoteStrike) : undefined,
    endnoteReference: endnoteStrike ? enabled(endnoteStrike) : undefined
  };
  const footnoteColor = inheritedProperty(footnoteStyle, "color"), endnoteColor = inheritedProperty(endnoteStyle, "color");
  const footnoteSize = inheritedProperty(footnoteStyle, "sz"), endnoteSize = inheritedProperty(endnoteStyle, "sz");
  const footnoteLabelStrike = inheritedProperty(footnoteStyle, "strike"), endnoteLabelStrike = inheritedProperty(endnoteStyle, "strike");
  const noteLabelFonts = {
    footnote: {...(footnoteSize ? {size: docxRunSize(attribute(footnoteSize, "val") ?? "")} : {}), bold: inherit(footnoteStyle, "b", false), italic: inherit(footnoteStyle, "i", false),
      color: footnoteColor ? docxRunColor(attribute(footnoteColor, "val"), ["themeColor", "themeTint", "themeShade"].some(name => attribute(footnoteColor, name) !== undefined)) : undefined,
      strike: footnoteLabelStrike ? enabled(footnoteLabelStrike) : false,
      underline: footnoteUnderline ? docxRunUnderline(attribute(footnoteUnderline, "val")) : 0,
      underlineColor: footnoteUnderline ? docxRunUnderlineColor(attribute(footnoteUnderline, "color"), ["themeColor", "themeTint", "themeShade"].some(name => attribute(footnoteUnderline, name) !== undefined), pdf) : undefined},
    endnote: {...(endnoteSize ? {size: docxRunSize(attribute(endnoteSize, "val") ?? "")} : {}), bold: inherit(endnoteStyle, "b", false), italic: inherit(endnoteStyle, "i", false),
      color: endnoteColor ? docxRunColor(attribute(endnoteColor, "val"), ["themeColor", "themeTint", "themeShade"].some(name => attribute(endnoteColor, name) !== undefined)) : undefined,
      strike: endnoteLabelStrike ? enabled(endnoteLabelStrike) : false,
      underline: endnoteUnderline ? docxRunUnderline(attribute(endnoteUnderline, "val")) : 0,
      underlineColor: endnoteUnderline ? docxRunUnderlineColor(attribute(endnoteUnderline, "color"), ["themeColor", "themeTint", "themeShade"].some(name => attribute(endnoteUnderline, name) !== undefined), pdf) : undefined}
  };
  const inheritCase = (style: XmlElement | undefined): "caps" | "smallCaps" | "none" | undefined => {
    for (let count = 0; style; count++) {
      if (count >= definitions.size) throw new Error("Invalid DOCX style inheritance cycle");
      const caps = child(child(style, "rPr"), "caps"), smallCaps = child(child(style, "rPr"), "smallCaps");
      if (caps || smallCaps) return caps && enabled(caps) ? "caps" : smallCaps && enabled(smallCaps) ? "smallCaps" : "none";
      style = definitions.get(attribute(child(style, "basedOn"), "val") ?? "");
    }
    return undefined;
  };
  const inheritRelief = (style: XmlElement | undefined): "emboss" | "imprint" | "none" | undefined => {
    for (let count = 0; style; count++) {
      if (count >= definitions.size) throw new Error("Invalid DOCX style inheritance cycle");
      const emboss = child(child(style, "rPr"), "emboss"), imprint = child(child(style, "rPr"), "imprint");
      if (emboss || imprint) return imprint && enabled(imprint) ? "imprint" : emboss && enabled(emboss) ? "emboss" : "none";
      style = definitions.get(attribute(child(style, "basedOn"), "val") ?? "");
    }
    return undefined;
  };
  const inheritStrike = (style: XmlElement | undefined): XmlElement | undefined => {
    for (let count = 0; style; count++) {
      if (count >= definitions.size) throw new Error("Invalid DOCX style inheritance cycle");
      const properties = child(style, "rPr"), property = child(properties, "dstrike") ?? child(properties, "strike");
      if (property) return property;
      style = definitions.get(attribute(child(style, "basedOn"), "val") ?? "");
    }
    return undefined;
  };
  const characterAlignment = (style: XmlElement | undefined): string | undefined => {
    for (let count = 0; style; count++) {
      if (count >= definitions.size) throw new Error("Invalid DOCX style inheritance cycle");
      const properties = child(style, "rPr");
      const alignment = child(properties, "vertAlign");
      if (alignment) return attribute(alignment, "val") ?? "";
      const offset = pdf && child(properties, "position");
      const position = offset ? docxRunPosition(attribute(offset, "val") ?? "") : 0;
      // Match the retained resolver: character styles use automatic scripts.
      if (position) return position < 0 ? "subscript" : "superscript";
      style = definitions.get(attribute(child(style, "basedOn"), "val") ?? "");
    }
    return undefined;
  };
  const inheritSize = (style: XmlElement | undefined) => {
    let size: number | undefined;
    for (let count = 0; style; count++) {
      if (count >= definitions.size) throw new Error("Invalid DOCX style inheritance cycle");
      const property = child(child(style, "rPr"), "sz");
      if (property && size === undefined) {
        const value = docxRunSize(attribute(property, "val") ?? "");
        // Keep validation, but unnamed default paragraph styles supply no PDF size.
        if (!pdf || style !== defaultStyle || attribute(child(style, "name"), "val")) size = value;
      }
      style = definitions.get(attribute(child(style, "basedOn"), "val") ?? "");
    }
    return size;
  };
  return (paragraph: XmlElement, run: XmlElement, tableBold?: boolean, tableColor?: XmlElement, tableSize?: string, tableItalic?: boolean, tableStrike?: boolean, tableUnderline?: XmlElement, automaticColor = "000000", tableDoubleStrike?: XmlElement, tableShadow?: boolean, tableSmallCaps?: boolean, tableOutline?: boolean, tableVerticalAlign?: XmlElement, tableCaps?: boolean, tableSpacing?: XmlElement, tableScale?: XmlElement, tableHighlight?: XmlElement, tableHidden?: boolean, tableImprint?: boolean, tableEmboss?: boolean, tableShading?: XmlElement, tableEmphasis?: XmlElement) => {
    const paragraphStyle = definitions.get(attribute(child(child(paragraph, "pPr"), "pStyle"), "val") ?? "") ?? defaultStyle;
    const properties = child(run, "rPr");
    const characterStyle = definitions.get(attribute(child(properties, "rStyle"), "val") ?? "");
    const paragraphCase = inheritCase(paragraphStyle), characterCase = inheritCase(characterStyle);
    const paragraphRelief = pdf ? inheritRelief(paragraphStyle) : undefined;
    const characterRelief = pdf ? inheritRelief(characterStyle) : undefined;
    const paragraphStrike = pdf ? inheritStrike(paragraphStyle) : undefined;
    const characterStrike = pdf ? inheritStrike(characterStyle) : undefined;
    const resolve = (name: string) => {
      const fallback = child(defaults, name), direct = child(properties, name);
      // Resolve each chain's nearest case setting before toggling across layers.
      if (name === "caps" || name === "smallCaps") {
        if (direct) return enabled(direct);
        if (child(properties, name === "caps" ? "smallCaps" : "caps")) return false;
        const active = paragraphCase === undefined ? !!fallback && enabled(fallback) : paragraphCase === name;
        if (characterCase !== undefined) return characterCase === name && !active;
        if (!caseDefined && name === "caps" && tableCaps !== undefined) return tableCaps;
        if (!caseDefined && name === "smallCaps" && tableSmallCaps !== undefined) return tableSmallCaps;
        return active;
      }
      // Resolve one strike mode per chain before the character layer toggles single strike.
      if (pdf && name === "strike" && !word(run, "lvl")) {
        if (direct) return enabled(direct);
        if (child(properties, "dstrike")) return false;
        const active = paragraphStrike ? word(paragraphStrike, "strike") && enabled(paragraphStrike) : !!fallback && enabled(fallback);
        if (characterStrike) return word(characterStrike, "strike") && enabled(characterStrike) && !active;
        if (tableStrike !== undefined && !strongerStrike) return tableStrike;
        return active;
      }
      // Resolve the nearest relief mode in each chain before toggling across layers.
      if (name === "emboss" || name === "imprint") {
        if (direct) return enabled(direct);
        if (child(properties, name === "emboss" ? "imprint" : "emboss")) return false;
        const active = paragraphRelief === undefined ? !!fallback && enabled(fallback) : paragraphRelief === name;
        if (characterRelief !== undefined) return characterRelief === name && !active;
        if (!reliefDefined && name === "emboss" && tableEmboss !== undefined) return tableEmboss;
        if (!reliefDefined && name === "imprint" && tableImprint !== undefined) return tableImprint;
        return active;
      }
      const inherited = inherit(characterStyle, name, inherit(paragraphStyle, name, fallback ? enabled(fallback) : false, true));
      if (name === "b" && tableBold !== undefined && !direct && !inheritedProperty(characterStyle, name) && !inheritedProperty(paragraphStyle, name)) return tableBold;
      if (name === "i" && tableItalic !== undefined && !direct && !inheritedProperty(characterStyle, name) && !inheritedProperty(paragraphStyle, name)) return tableItalic;
      // Document defaults supply toggle state, not an authored hidden range.
      if (name === "vanish" && !direct && !inheritedProperty(characterStyle, name) && !inheritedProperty(paragraphStyle, name)) return tableHidden ?? false;
      if (name === "shadow" && tableShadow !== undefined && !direct && !inheritedProperty(characterStyle, name) && !inheritedProperty(paragraphStyle, name)) return tableShadow;
      if (name === "strike" && tableStrike !== undefined && !strongerStrike) return tableStrike;
      if (name === "outline" && tableOutline !== undefined && !direct && !inheritedProperty(characterStyle, name) && !inheritedProperty(paragraphStyle, name)) return tableOutline;
      return direct ? enabled(direct) : inherited;
    };
    const fallbackSize = child(defaults, "sz");
    const paragraphSize = inheritSize(paragraphStyle);
    // Writer lets table styles replace only the default paragraph style's 11/12pt,
    // unless overrideTableStyleFontSizeAndJustification disables that exception.
    const useTableSize = pdf && tableSize !== undefined && (paragraphSize === undefined || paragraphStyle === defaultStyle && !overrideTableStyleFontSize && (paragraphSize === 11 || paragraphSize === 12));
    const size = inheritSize(characterStyle) ?? (useTableSize ? docxRunSize(tableSize) : paragraphSize) ?? (fallbackSize ? docxRunSize(attribute(fallbackSize, "val") ?? "") : pdf && runDefaults ? 10 : undefined);
    // Both tags select one case mode; either stronger tag replaces table formatting, including false.
    const caseDefined = ["caps", "smallCaps"].some(name => child(properties, name) || inheritedProperty(characterStyle, name) || inheritedProperty(paragraphStyle, name));
    // Either stronger relief tag replaces both table modes, including false.
    const reliefDefined = pdf && ["emboss", "imprint"].some(name => child(properties, name) || inheritedProperty(characterStyle, name) || inheritedProperty(paragraphStyle, name));
    // Single and double strike share one table-style item, including false resets.
    const strongerStrike = ["strike", ...(pdf ? ["dstrike"] : [])].some(name => child(properties, name) || inheritedProperty(characterStyle, name) || inheritedProperty(paragraphStyle, name));
    const language = attribute(child(properties, "lang"), "val") ?? attribute(inheritedProperty(characterStyle, "lang", "val"), "val") ?? attribute(inheritedProperty(paragraphStyle, "lang", "val"), "val") ?? attribute(child(defaults, "lang"), "val");
    const complexLanguage = attribute(child(properties, "lang"), "bidi") ?? attribute(inheritedProperty(characterStyle, "lang", "bidi"), "bidi") ?? attribute(inheritedProperty(paragraphStyle, "lang", "bidi"), "bidi") ?? attribute(child(defaults, "lang"), "bidi");
    // Qualified for the pinned Writer WASM's ar-SA defaults; Western fonts
    // and unsupported/unspecified CTL locales keep their existing selection.
    const fontFamilyCs = pdf ? attribute(child(properties, "rFonts"), "cs") ?? attribute(inheritedProperty(characterStyle, "rFonts", "cs"), "cs") ?? attribute(inheritedProperty(paragraphStyle, "rFonts", "cs"), "cs") ?? attribute(child(defaults, "rFonts"), "cs") ?? (complexLanguage?.toLowerCase() === "ar-sa" ? "Noto Sans" : undefined) : undefined;
    const complexSize = pdf ? child(properties, "szCs") ?? inheritedProperty(characterStyle, "szCs") ?? inheritedProperty(paragraphStyle, "szCs") ?? child(defaults, "szCs") : undefined;
    // Writer starts CTL at 12pt, or 10pt when document run defaults are imported.
    const sizeCs = complexSize ? docxRunSize(attribute(complexSize, "val") ?? "") : pdf ? (runDefaults ? 10 : 12) : undefined;
    const color = child(properties, "color") ?? inheritedProperty(characterStyle, "color") ?? inheritedProperty(paragraphStyle, "color") ?? tableColor ?? child(defaults, "color");
    const border = pdf ? child(properties, "bdr") ?? inheritedProperty(characterStyle, "bdr") ?? inheritedProperty(paragraphStyle, "bdr") ?? child(defaults, "bdr") : undefined;
    const shading = child(properties, "shd") ?? inheritedProperty(characterStyle, "shd") ?? inheritedProperty(paragraphStyle, "shd") ?? tableShading ?? child(defaults, "shd");
    const background = shading ? docxShading(attribute(shading, "val"), attribute(shading, "fill"), attribute(shading, "color"), false, "run") : undefined;
    const highlight = pdf ? child(properties, "highlight") ?? inheritedProperty(paragraphStyle, "highlight") ?? tableHighlight : undefined;
    // Either stronger strike tag replaces the body mode; numbering keeps independent flags.
    const doubleStrike = pdf ? child(properties, "dstrike") ??
      (word(run, "lvl") ? inheritedProperty(characterStyle, "dstrike") ?? inheritedProperty(paragraphStyle, "dstrike") :
        child(properties, "strike") ?? characterStrike ?? paragraphStrike) ??
      (strongerStrike ? undefined : tableDoubleStrike) ?? child(defaults, "dstrike") : undefined;
    const inheritedUnderline = (style: XmlElement | undefined) => {
      let result: XmlElement | undefined;
      for (let count = 0; style; count++) {
        if (count >= definitions.size) throw new Error("Invalid DOCX style inheritance cycle");
        result = inheritDocxUnderline(result, child(child(style, "rPr"), "u"));
        style = definitions.get(attribute(child(style, "basedOn"), "val") ?? "");
      }
      return result;
    };
    // Character styles and direct formatting replace paint; an omitted kind still inherits.
    const underline = child(properties, "u") ?? inheritedProperty(characterStyle, "u") ??
      inheritDocxUnderline(inheritedUnderline(paragraphStyle), inheritDocxUnderline(tableUnderline, child(defaults, "u")));
    const underlineKind = attribute(child(properties, "u"), "val") ?? attribute(inheritedProperty(characterStyle, "u", "val"), "val") ??
      attribute(inheritedProperty(paragraphStyle, "u", "val"), "val") ?? attribute(tableUnderline, "val") ?? attribute(child(defaults, "u"), "val");
    // Hidden paragraph paint survives a direct visibility reset on the run.
    const defaultHidden = child(defaults, "vanish");
    const paragraphHidden = pdf && inherit(paragraphStyle, "vanish", defaultHidden ? enabled(defaultHidden) : false, true);
    const spacing = pdf ? child(properties, "spacing") ?? inheritedProperty(characterStyle, "spacing") ?? inheritedProperty(paragraphStyle, "spacing") ?? tableSpacing ?? child(defaults, "spacing") : undefined;
    const kern = pdf ? child(properties, "kern") ?? inheritedProperty(characterStyle, "kern") ?? inheritedProperty(paragraphStyle, "kern") ?? child(defaults, "kern") : undefined;
    // Writer resets automatic kerning only when document run defaults are present.
    const threshold = kern ? Number(attribute(kern, "val") ?? "") : pdf && !runDefaults ? 1 : 0;
    if (kern && (!attribute(kern, "val")?.trim() || !Number.isInteger(threshold) || threshold < 0)) throw new Error("Invalid DOCX kerning threshold");
    const emphasis = pdf ? child(properties, "em") ?? inheritedProperty(characterStyle, "em") ?? inheritedProperty(paragraphStyle, "em") ?? tableEmphasis ?? child(defaults, "em") : undefined;
    const scale = pdf ? child(properties, "w") ?? inheritedProperty(characterStyle, "w") ?? inheritedProperty(paragraphStyle, "w") ?? tableScale ?? child(defaults, "w") : undefined;
    const eastAsianLayout = pdf ? child(properties, "eastAsianLayout") ?? inheritedProperty(characterStyle, "eastAsianLayout") ?? inheritedProperty(paragraphStyle, "eastAsianLayout") ?? child(defaults, "eastAsianLayout") : undefined;
    const rotation = pdf ? [child(properties, "eastAsianLayout"), inheritedProperty(characterStyle, "eastAsianLayout", "vert"), inheritedProperty(paragraphStyle, "eastAsianLayout", "vert"), child(defaults, "eastAsianLayout")]
      .find(property => attribute(property, "vert") !== undefined || attribute(property, "vertCompress") !== undefined) : undefined;
    const directAlignment = child(properties, "vertAlign");
    const value = directAlignment ? attribute(directAlignment, "val") : characterAlignment(characterStyle)
      ?? attribute(inheritedProperty(paragraphStyle, "vertAlign") ?? tableVerticalAlign ?? child(defaults, "vertAlign"), "val");
    const verticalAlign: "superscript" | "subscript" | undefined = value === "superscript" || value === "subscript" ? value : undefined;
    return {characterStyle: characterStyle ? characterStyles.get(characterStyle) : undefined, baselineRise: value === "baseline" ? 0 : undefined, autoColor: !color || attribute(color, "val") === "auto", combineBrackets: attribute(eastAsianLayout, "combineBrackets"), combine: ["1", "true", "on"].includes(attribute(eastAsianLayout, "combine") ?? ""), rotation: ["1", "true", "on"].includes(attribute(rotation, "vert") ?? ""), autoKerning: threshold !== 0, hidden: pdf && resolve("vanish"), turkishCase: language?.toLowerCase().split("-")[0] === "tr", fontFamilyCs, italicCs: pdf && resolve("iCs"), sizeCs, boldCs: pdf && resolve("bCs"), border: docxRunBorder(attribute(border, "val"), attribute(border, "sz"), attribute(border, "color"), attribute(border, "space")), shadow: pdf && resolve("shadow"), imprint: pdf && resolve("imprint"), emboss: pdf && resolve("emboss"), shading: background, emphasis: emphasis ? Math.max(0, ["none", "dot", "circle", "comma", "underDot"].indexOf(attribute(emphasis, "val") ?? "")) : undefined, size, outline: pdf && resolve("outline"), horizontalScale: scale ? docxRunScale(attribute(scale, "val") ?? "") : undefined, characterSpacing: spacing ? docxRunSpacing(attribute(spacing, "val") ?? "") : undefined, verticalAlign, underlineColor: underline && docxRunUnderline(underlineKind) ? docxRunUnderlineColor(attribute(underline, "color"), ["themeColor", "themeTint", "themeShade"].some(name => attribute(underline, name) !== undefined), pdf) : undefined, underline: underline ? docxRunUnderline(underlineKind) : paragraphHidden ? docxRunUnderline("dotted") : 0, shadingNone: attribute(highlight, "val") === "none" || undefined, highlight: highlight ? docxNoteHighlight(attribute(highlight, "val")) : undefined, color: color ? attribute(color, "val") === "auto" ? automaticColor : docxRunColor(attribute(color, "val"), ["themeColor", "themeTint", "themeShade"].some(name => attribute(color, name) !== undefined)) : undefined, strike: doubleStrike && word(doubleStrike, "dstrike") && docxRunStrike("dstrike", attribute(doubleStrike, "val")) ? "double" as const : resolve("strike"), noteLabelFonts, noteAnchorUnderlines, noteAnchorColors, noteAnchorSizes, noteAnchorBolds, noteAnchorItalics, noteAnchorStrikes, bold: resolve("b"), italic: resolve("i"), caps: resolve("caps"), smallCaps: resolve("smallCaps") && !resolve("caps")};
  };
}
