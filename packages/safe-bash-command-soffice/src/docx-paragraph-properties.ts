import type {DocxTextAlignment} from "./docx-text-alignment.js";
import type { XmlElement } from "@poe-code/safe-fs/xml";
import { docxHeadingBeforeSpacing, docxParagraphLineCount } from "./docx-paragraph-spacing.js";
import type { DocxTabStop } from "./docx-tab-stops.js";

/** Resolve paragraph alignment, indentation, spacing, tab stops, keep-lines and paragraph/section page breaks in one style walk. */
export function docxParagraphProperties(root: XmlElement | undefined, document: XmlElement, pdf = false, overrideTableStyleJustification = false, doNotUseHTMLParagraphAutoSpacing = false) {
  const child = (node: XmlElement | undefined, name: string) => node?.children.find(entry => entry.localName === name);
  const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(entry => entry.localName === name && entry.namespace !== "http://www.w3.org/2000/xmlns/")?.value;
  const property = (node: XmlElement | undefined, name = "pageBreakBefore"): boolean | undefined => {
    const before = child(child(node, "pPr"), name);
    return before ? [undefined, "1", "true", "on"].includes(attribute(before, "val")) : undefined;
  };
  const justification = (node: XmlElement | undefined, name = "jc") => {
    const element = child(child(node, "pPr"), name);
    return element ? attribute(element, "val") ?? "" : undefined;
  };
  const indentation = (node: XmlElement | undefined) => {
    const element = child(child(node, "pPr"), "ind");
    return [attribute(element, "start") ?? attribute(element, "left"), attribute(element, "firstLine"), attribute(element, "hanging"), attribute(element, "end") ?? attribute(element, "right")];
  };
  const firstParagraphs = new Set<XmlElement>();
  const lastCellParagraphs = new Set<XmlElement>();
  if (!doNotUseHTMLParagraphAutoSpacing) {
    const pending = [document];
    while (pending.length) {
      const node = pending.pop()!;
      if (node.localName === "body" || node.localName === "tc") {
        const first = node.children.find(child => child.localName === "p" || child.localName === "tbl");
        if (first?.localName === "p") firstParagraphs.add(first);
        if (node.localName === "tc") {
          let last: XmlElement | undefined;
          for (const child of node.children) if (child.localName === "p" || child.localName === "tbl") last = child;
          if (last?.localName === "p") lastCellParagraphs.add(last);
        }
      }
      pending.push(...node.children);
    }
  }
  const spacing = (node: XmlElement | undefined) => {
    const element = child(child(node, "pPr"), "spacing");
    const values = ["before", "after", "line", "lineRule"].map(name => attribute(element, name));
    if (node?.localName === "p") {
      if (["1", "true", "on"].includes(attribute(element, "beforeAutospacing") ?? ""))
        values[0] = doNotUseHTMLParagraphAutoSpacing ? "100" : firstParagraphs.has(node) ? "0" : "280";
      else values[0] ??= docxParagraphLineCount(attribute(element, "beforeLines"));
      if (["1", "true", "on"].includes(attribute(element, "afterAutospacing") ?? ""))
        values[1] = doNotUseHTMLParagraphAutoSpacing ? "100" : lastCellParagraphs.has(node) ? "0" : "280";
      else values[1] ??= docxParagraphLineCount(attribute(element, "afterLines"));
    }
    // An explicit auto rule without a value resets inherited spacing to single.
    if (values[3] === "auto") values[2] ??= "240";
    return values;
  };
  const inheritTabs = (tabs: readonly XmlElement[] | undefined, stops: Map<number, DocxTabStop | undefined>) => {
    for (const tab of tabs ?? []) {
      if (tab.localName !== "tab") continue;
      const value = attribute(tab, "pos")?.trim(), digits = value?.startsWith("-") ? value.slice(1) : value;
      if (!digits || digits.length > 64 || [...digits].some(char => char < "0" || char > "9") || !Number.isSafeInteger(Number(value)))
        throw new Error("Invalid DOCX tab stops");
      const position = Number(value) / 20;
      if (stops.has(position)) continue;
      if (stops.size >= 64) throw new Error("Unsupported DOCX tab stops: more than 64 stops");
      const valueAlignment = attribute(tab, "val"), alignment = valueAlignment === "num" ? "left" : valueAlignment, leader = attribute(tab, "leader");
      stops.set(position, alignment === "left" || alignment === "right" || alignment === "center" || alignment === "decimal"
        ? {position, alignment, leader: leader === "dot" || leader === "hyphen" || leader === "middleDot" ? leader : leader === "underscore" || leader === "heavy" ? "underscore" : undefined} : undefined);
    }
  };
  const definitions = new Map<string, XmlElement>();
  let defaultStyle: XmlElement | undefined;
  for (const style of root?.children ?? []) {
    if (style.localName !== "style" || attribute(style, "type") !== "paragraph") continue;
    const id = attribute(style, "styleId");
    if (id === undefined) continue;
    definitions.set(id, style);
    if (["1", "true", "on"].includes(attribute(style, "default") ?? "")) defaultStyle = style;
  }
  const defaults = property(child(child(root, "docDefaults"), "pPrDefault"));
  const defaultKeepLines = property(child(child(root, "docDefaults"), "pPrDefault"), "keepLines");
  const defaultContextualSpacing = property(child(child(root, "docDefaults"), "pPrDefault"), "contextualSpacing");
  const defaultSnapToGrid = property(child(child(root, "docDefaults"), "pPrDefault"), "snapToGrid");
  const defaultSuppressLineNumbers = property(child(child(root, "docDefaults"), "pPrDefault"), "suppressLineNumbers");
  const defaultRtl = property(child(child(root, "docDefaults"), "pPrDefault"), "bidi");
  const defaultTextAlignment = justification(child(child(root, "docDefaults"), "pPrDefault"), "textAlignment");
  const defaultAlignment = justification(child(child(root, "docDefaults"), "pPrDefault"));
  const defaultIndent = indentation(child(child(root, "docDefaults"), "pPrDefault"));
  const defaultSpacing = spacing(child(child(root, "docDefaults"), "pPrDefault"));
  const defaultTabs = child(child(root, "docDefaults"), "pPrDefault");
  const sectionBreaks = new Set<XmlElement>(), pending = [document];
  let sectionStart: XmlElement | undefined, afterSection = false;
  while (pending.length) {
    const block = pending.pop()!;
    if (!["p", "tbl", "sectPr"].includes(block.localName)) { pending.push(...[...block.children].reverse()); continue; }
    if (afterSection && block.localName !== "sectPr") { sectionStart = block; afterSection = false; }
    const section = block.localName === "sectPr" ? block : block.localName === "p" ? child(child(block, "pPr"), "sectPr") : undefined;
    if (!section) continue;
    const type = attribute(child(section, "type"), "val");
    if (sectionStart && (type === undefined || type === "nextPage" || type === "oddPage" || type === "evenPage" ||
        type === "nextColumn" && Number(attribute(child(section, "cols"), "num") ?? 1) === 1)) sectionBreaks.add(sectionStart);
    sectionStart = undefined; afterSection = true;
  }
  return (paragraph: XmlElement, numberingLevel?: XmlElement, tableAlignment?: string, tableAfterSpacing?: string, tableBefore?: string, tableLineSpacing?: readonly (string | undefined)[], tableRightIndent?: string, tableHangingIndent?: string, tableLeftIndent?: string, tableFirstLineIndent?: string, tableTabStops?: readonly XmlElement[]): {pageBreakBefore: boolean; keepLines: boolean | undefined; suppressLineNumbers: boolean; snapToGrid: boolean; direction: "ltr" | "rtl"; alignment: "center" | "right" | "both" | "distribute" | undefined; textAlignment: DocxTextAlignment | undefined; indent: (string | undefined)[] | undefined; spacing: (string | undefined)[]; context: {style: string; enabled: boolean}; tabStops: DocxTabStop[]; shading: XmlElement | undefined} => {
    const stops = new Map<number, DocxTabStop | undefined>();
    inheritTabs(child(child(paragraph, "pPr"), "tabs")?.children, stops);
    let enabled = property(paragraph);
    let keepLines = property(paragraph, "keepLines");
    let shading = child(child(paragraph, "pPr"), "shd");
    let contextualSpacing = property(paragraph, "contextualSpacing");
    let rtl = property(paragraph, "bidi");
    let snapToGrid = property(paragraph, "snapToGrid");
    let suppressLineNumbers = property(paragraph, "suppressLineNumbers");
    const directAlignment = justification(paragraph);
    let textAlignment = justification(paragraph, "textAlignment");
    let alignment: string | undefined;
    const indent = indentation(paragraph);
    const styleIndent: (string | undefined)[] = [];
    const paragraphNumbering = attribute(child(child(child(paragraph, "pPr"), "numPr"), "numId"), "val");
    let styleNumbering: string | undefined;
    const spaces = spacing(paragraph);
    let style = definitions.get(attribute(child(child(paragraph, "pPr"), "pStyle"), "val") ?? "") ?? defaultStyle;
    const isDefaultStyle = style === defaultStyle;
    const styleIdentity = attribute(style, "styleId") ?? "";
    for (let visited = 0; style; visited++) {
      if (visited >= definitions.size) throw new Error("Invalid DOCX style inheritance cycle");
      inheritTabs(child(child(style, "pPr"), "tabs")?.children, stops);
      enabled ??= property(style);
      keepLines ??= property(style, "keepLines");
      shading ??= child(child(style, "pPr"), "shd");
      contextualSpacing ??= property(style, "contextualSpacing");
      rtl ??= property(style, "bidi");
      snapToGrid ??= property(style, "snapToGrid");
      suppressLineNumbers ??= property(style, "suppressLineNumbers");
      alignment ??= justification(style);
      textAlignment ??= justification(style, "textAlignment");
      styleNumbering ??= attribute(child(child(child(style, "pPr"), "numPr"), "numId"), "val");
      const inherited = indentation(style);
      if (styleIndent[1] !== undefined || styleIndent[2] !== undefined) { inherited[1] = undefined; inherited[2] = undefined; }
      for (let index = 0; index < inherited.length; index++) styleIndent[index] ??= inherited[index];
      const inheritedSpacing = spacing(style);
      for (let index = 0; index < spaces.length; index++) spaces[index] ??= inheritedSpacing[index];
      const parent = attribute(child(style, "basedOn"), "val");
      if (pdf) spaces[0] ??= docxHeadingBeforeSpacing(attribute(child(style, "name"), "val"), parent, !!child(defaultTabs, "pPr"));
      style = definitions.get(parent ?? "");
    }
    // Disabling a numbered style clears its left and first-line indents, including inherited values.
    if (paragraphNumbering === "0" && styleNumbering !== undefined && styleNumbering !== "0") {
      styleIndent[0] = "0"; styleIndent[1] = "0"; styleIndent[2] = undefined;
    }
    inheritTabs(child(child(numberingLevel, "pPr"), "tabs")?.children, stops);
    inheritTabs(tableTabStops, stops);
    inheritTabs(child(child(defaultTabs, "pPr"), "tabs")?.children, stops);
    // Only the default paragraph style's left alignment has the compatibility exception.
    if (tableAlignment !== undefined && (alignment === undefined || isDefaultStyle && alignment === "left" && !overrideTableStyleJustification)) alignment = tableAlignment;
    alignment = directAlignment ?? alignment ?? defaultAlignment;
    alignment = alignment === "start" ? "left" : alignment === "end" ? "right" : alignment;
    rtl ??= defaultRtl;
    if (rtl) alignment = alignment === "right" ? "left" : alignment === undefined || alignment === "left" ? "right" : alignment;
    const levelIndent = indentation(numberingLevel);
    const directNumbering = numberingLevel && paragraphNumbering !== undefined;
    // Direct numbering outranks style indents; style-supplied numbering does not.
    for (const inherited of [...(directNumbering ? [levelIndent, styleIndent] : [styleIndent, levelIndent]), [tableLeftIndent, tableFirstLineIndent, tableHangingIndent, tableRightIndent], [...defaultIndent]]) {
      if (indent[1] !== undefined || indent[2] !== undefined) { inherited[1] = undefined; inherited[2] = undefined; }
      for (let index = 0; index < indent.length; index++) indent[index] ??= inherited[index];
    }
    spaces[0] ??= tableBefore;
    spaces[2] ??= tableLineSpacing?.[0];
    spaces[3] ??= tableLineSpacing?.[1];
    spaces[1] ??= tableAfterSpacing;
    for (let index = 0; index < spaces.length; index++) spaces[index] ??= defaultSpacing[index];
    textAlignment ??= defaultTextAlignment;
    return {
      textAlignment: textAlignment === "auto" || textAlignment === "top" || textAlignment === "center" || textAlignment === "baseline" || textAlignment === "bottom" ? textAlignment : undefined,
      direction: rtl ? "rtl" : "ltr",
      shading: shading ?? child(child(defaultTabs, "pPr"), "shd"),
      keepLines: keepLines ?? defaultKeepLines,
      snapToGrid: snapToGrid ?? defaultSnapToGrid ?? true,
      suppressLineNumbers: suppressLineNumbers ?? defaultSuppressLineNumbers ?? false,
      spacing: spaces,
      context: {style: styleIdentity, enabled: contextualSpacing ?? defaultContextualSpacing ?? false},
      tabStops: [...stops.values()].filter((stop): stop is DocxTabStop => stop !== undefined).sort((a, b) => a.position - b.position),
      pageBreakBefore: sectionBreaks.has(paragraph) || (paragraph.localName === "p" && (enabled ?? defaults ?? false)),
      indent: indent.some(value => value !== undefined) ? indent : undefined,
      alignment: alignment === "center" || alignment === "right" || alignment === "both" || alignment === "distribute" ? alignment : undefined
    };
  };
}
