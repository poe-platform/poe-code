import { docxNoteAnchorKind } from "./docx-note-style.js";
import type { XmlElement } from "@poe-code/safe-fs/xml";

export const docxFontFamilies = ["Helvetica", "Courier", "Times-Roman", "Caladea", "Carlito", "NotoSerif", "Noto Sans", "Times New Roman", "Arial", "DejaVu Sans", "OpenSymbol", "Symbol", "Wingdings", "DejaVu Sans Mono"] as const;
export type DocxFontFamily = typeof docxFontFamilies[number];

export function docxThemeFont(name: string | undefined, fallback: string | undefined, theme?: {major?: string | undefined; minor?: string | undefined}): string | undefined {
  if (name === undefined) return fallback;
  const selected = name === "majorHAnsi" || name === "majorAscii" ? theme?.major : name === "minorHAnsi" || name === "minorAscii" ? theme?.minor : undefined;
  if (!selected) throw new Error("Unsupported DOCX run font: unresolved Latin theme selection");
  return selected;
}

/** Portable standard faces and bundled compatible fonts need no host font access. */
export function docxRunFont(ascii?: string, hAnsi?: string, asciiTheme?: string, hAnsiTheme?: string, theme?: {major?: string | undefined; minor?: string | undefined}): DocxFontFamily | undefined {
  ascii = docxThemeFont(asciiTheme, ascii, theme); hAnsi = docxThemeFont(hAnsiTheme, hAnsi, theme);
  const family = (name: string): DocxFontFamily => {
    switch (name.trim().toLowerCase()) {
      case "aptos": case "aptos display": return "NotoSerif";
      case "symbol": return "Symbol";
      case "wingdings": return "Wingdings";
      case "noto sans": return "Noto Sans";
      case "arial": case "liberation sans": return "Arial";
      case "dejavu sans": return "DejaVu Sans";
      case "helvetica": return "Helvetica";
      case "calibri": case "calibri light": case "carlito": return "Carlito";
      case "courier new": case "courier": case "liberation mono": return "Courier";
      case "cambria": case "caladea": return "Caladea";
      case "times new roman": case "liberation serif": return "Times New Roman";
      case "times": case "times-roman": return "Times-Roman";
      default: throw new Error("Unsupported DOCX run font family");
    }
  };
  const first = ascii === undefined ? undefined : family(ascii), second = hAnsi === undefined ? undefined : family(hAnsi);
  if (first === "Arial" && second === "Helvetica" || first === "Helvetica" && second === "Arial") return "Arial";
  if (first && second && first !== second) throw new Error("Unsupported DOCX run font: mixed ASCII and hAnsi families");
  return first ?? second;
}

export function docxFontName(family: DocxFontFamily = "Helvetica", bold = false, italic = false) {
  if (family === "Times-Roman" || family === "Times New Roman") return bold ? italic ? "Times-BoldItalic" : "Times-Bold" : italic ? "Times-Italic" : "Times-Roman";
  if (family === "Courier") return bold ? italic ? "Courier-BoldOblique" : "Courier-Bold" : italic ? "Courier-Oblique" : "Courier";
  return bold ? italic ? "Helvetica-BoldOblique" : "Helvetica-Bold" : italic ? "Helvetica-Oblique" : "Helvetica";
}

type DocxFontSelection = {ascii?: XmlElement; hAnsi?: XmlElement};

/** Resolve the same document/style/direct precedence as the retained reader. */
export class DocxRunFonts {
  private readonly styles = new Map<string, XmlElement>();
  private readonly defaults: XmlElement | undefined;
  private paragraph: XmlElement | undefined;
  private character: XmlElement | undefined;
  private readonly anchorStyles: {footnote?: XmlElement; endnote?: XmlElement} = {};
  private readonly noteStyles: {footnote?: XmlElement; endnote?: XmlElement} = {};
  private readonly theme: {major?: string | undefined; minor?: string | undefined} = {};
  constructor(root?: XmlElement, theme?: XmlElement, pdf = false) {
    const scheme = theme?.children.find(node => node.localName === "themeElements")?.children.find(node => node.localName === "fontScheme");
    for (const name of ["major", "minor"] as const) this.theme[name] = scheme?.children.find(node => node.localName === name + "Font")?.children.find(node => node.localName === "latin")?.attributes.find(attr => attr.localName === "typeface")?.value;
    // OOXML starts with Calibri; encountering rPrDefault resets the face to Times.
    this.defaults = root?.children.find(node => node.localName === "docDefaults")?.children.find(node => node.localName === "rPrDefault");
    for (const style of root?.children ?? []) {
      if (style.localName !== "style") continue;
      const attribute = (name: string) => style.attributes.find(attr => attr.localName === name)?.value;
      const id = attribute("styleId");
      const type = attribute("type");
      const name = style.children.find(child => child.localName === "name")?.attributes.find(attr => attr.localName === "val")?.value;
      // PDF font selection excludes unnamed OOXML paragraph and character styles.
      if (pdf && (type === "character" || type === "paragraph") && !name) continue;
      if (type === "character") {
        const anchorKind = docxNoteAnchorKind(name);
        if (anchorKind) this.anchorStyles[anchorKind] = style;
        if (name === "footnote reference" || name === "Footnote Reference") this.noteStyles.footnote = style;
        if (name === "endnote reference" || name === "Endnote Reference") this.noteStyles.endnote = style;
      }
      if (id) this.styles.set(id, style);
      if (["1", "true", "on"].includes(attribute("default") ?? "")) {
        if (attribute("type") === "paragraph") this.paragraph = style;
        // PDF import retains the default flag as metadata, without selecting the character font.
        if (!pdf && attribute("type") === "character") this.character = style;
      }
    }
  }
  private properties(node?: XmlElement): DocxFontSelection | undefined {
    const fonts = node?.localName === "rFonts" ? node : node?.children.find(child => child.localName === "rPr")?.children.find(child => child.localName === "rFonts");
    const selection: DocxFontSelection = {};
    for (const name of ["ascii", "hAnsi"] as const)
      if (fonts?.attributes.some(attr => attr.localName === name || attr.localName === name + "Theme")) selection[name] = fonts;
    return selection.ascii || selection.hAnsi ? selection : undefined;
  }
  private inherit(style: XmlElement | undefined): DocxFontSelection | undefined {
    let selection: DocxFontSelection | undefined;
    for (let count = 0; style; count++) {
      if (count >= this.styles.size) throw new Error("Invalid DOCX style inheritance cycle");
      const parent = this.properties(style);
      if (parent) selection = {...parent, ...selection};
      const id = style.children.find(child => child.localName === "basedOn")?.attributes.find(attr => attr.localName === "val")?.value;
      style = id ? this.styles.get(id) : undefined;
    }
    return selection;
  }
  private font(selection?: DocxFontSelection, asciiOnly = false): {fontFamily: DocxFontFamily; sourceFontFamily: string} | undefined {
    const attribute = (font: XmlElement | undefined, name: string) => font?.attributes.find(attr => attr.localName === name)?.value;
    const ascii = docxThemeFont(attribute(selection?.ascii, "asciiTheme"), attribute(selection?.ascii, "ascii"), this.theme);
    const hAnsi = asciiOnly && ascii !== undefined ? undefined
      : docxThemeFont(attribute(selection?.hAnsi, "hAnsiTheme"), attribute(selection?.hAnsi, "hAnsi"), this.theme);
    const fontFamily = docxRunFont(ascii, hAnsi);
    return fontFamily ? {fontFamily, sourceFontFamily: (ascii ?? hAnsi)!} : undefined;
  }
  numbering(paragraph: XmlElement, level: XmlElement): DocxFontFamily | undefined {
    const properties = paragraph.children.find(child => child.localName === "pPr");
    const paragraphId = properties?.children.find(child => child.localName === "pStyle")?.attributes.find(attr => attr.localName === "val")?.value;
    const levelId = level.children.find(child => child.localName === "rPr")?.children.find(child => child.localName === "rStyle")?.attributes.find(attr => attr.localName === "val")?.value;
    return (this.font(this.properties(level)) ?? this.font(this.inherit(levelId ? this.styles.get(levelId) : undefined))
      ?? this.font(this.properties(properties)) ?? this.font(this.inherit(paragraphId ? this.styles.get(paragraphId) ?? this.paragraph : this.paragraph)) ?? this.font(this.properties(this.defaults)))?.fontFamily ?? (this.defaults ? "Times New Roman" : "Carlito");
  }
  anchorFamily(kind: "footnoteReference" | "endnoteReference"): DocxFontFamily | undefined {
    return this.font(this.properties(this.anchorStyles[kind === "footnoteReference" ? "footnote" : "endnote"]), true)?.fontFamily;
  }
  resolve(paragraph: XmlElement, run: XmlElement, tableFonts?: XmlElement, noteKind?: "footnote" | "endnote"): {fontFamily: DocxFontFamily; sourceFontFamily: string} {
    const selector = (node: XmlElement, properties: string, name: string) => node.children.find(child => child.localName === properties)?.children.find(child => child.localName === name)?.attributes.find(attr => attr.localName === "val")?.value;
    const paragraphId = selector(paragraph, "pPr", "pStyle"), runId = selector(run, "rPr", "rStyle");
    const isAscii = (node: XmlElement): boolean => {
      if (["noBreakHyphen", "softHyphen", "sym"].includes(node.localName)) return false;
      for (const char of node.text) if (char.charCodeAt(0) > 127) return false;
      return node.children.every(isAscii);
    };
    const asciiOnly = isAscii(run);
    const inherited = this.inherit(paragraphId ? this.styles.get(paragraphId) ?? this.paragraph : this.paragraph);
    return this.font({...this.properties(tableFonts) ?? (inherited ? undefined : this.properties(this.defaults)), ...inherited,
      ...this.inherit(runId ? this.styles.get(runId) ?? this.character : this.character),
      ...this.inherit(noteKind ? this.noteStyles[noteKind] : undefined),
      ...this.properties(run)}, asciiOnly) ?? {fontFamily: this.defaults ? "Times New Roman" : "Carlito", sourceFontFamily: this.defaults ? "Times New Roman" : "Calibri"};
  }
}
