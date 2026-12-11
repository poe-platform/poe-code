import { docxColumnGap, validateDocxColumnElement } from "./docx-columns.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { resolvePath } from "@poe-code/safe-fs/core";
import { DocxStoryTable } from "./docx-story-table.js";

export interface DocxStories {
  columnGap?: number;
  first?: { header: DocxStoryPart[]; footer: DocxStoryPart[] };
  even?: { header: DocxStoryPart[]; footer: DocxStoryPart[] };
  header: DocxStoryPart[];
  footer: DocxStoryPart[];
  margins: { top: number; bottom: number; left: number; right: number; header: number; footer: number };
}

type DocxStoryPart = string | { field: "PAGE" | "NUMPAGES" } | { row: DocxStoryCell[] };
export interface DocxStoryCell { width: number; parts: DocxStoryPart[] }
type DocxStoryLine = {text: string; x: number}[];

/** Only pagination fields are interpreted; cached results never enter the story. */
export class DocxStoryContent {
  readonly parts: DocxStoryPart[] = [];
  private field: { instruction: string; result: boolean } | undefined;
  private readonly bounds: DocxStoryLines;
  constructor(width: number, private readonly height: number) { this.bounds = new DocxStoryLines(width, height); }
  addRow(cells: DocxStoryCell[]): void {
    this.finish();
    const count = Math.max(1, ...cells.map(cell => renderDocxStory(cell.parts, cell.width, this.height, 1, 1).length));
    for (let index = 0; index < count; index++) this.bounds.endLine();
    this.parts.push({row: cells});
  }
  add(text: string): void {
    if (this.field) {
      if (!this.field.result && text.trim()) throw new Error("Invalid DOCX header/footer field instruction content");
      return;
    }
    this.bounds.add(text);
    const last = this.parts.length - 1;
    if (typeof this.parts[last] === "string") this.parts[last] += text;
    else this.parts.push(text);
  }
  simple(instruction: string): void {
    if (this.field) throw new Error("Unsupported nested DOCX header/footer field");
    if (instruction.length > 256) throw new Error("Unsupported DOCX header/footer field instruction");
    const words: string[] = [];
    let word = "";
    for (const char of instruction) {
      if (!char.trim()) { if (word) words.push(word); word = ""; }
      else word += char;
    }
    if (word) words.push(word);
    const name = words[0]?.toUpperCase();
    if ((name !== "PAGE" && name !== "NUMPAGES") || !(words.length === 1 ||
      words.length === 3 && words[1] === "\\*" && words[2]?.toUpperCase() === "MERGEFORMAT"))
      throw new Error("Unsupported DOCX header/footer field instruction");
    this.bounds.add("1");
    this.parts.push({field: name});
  }
  marker(type: string | undefined): void {
    if (type === "begin" && !this.field) this.field = {instruction: "", result: false};
    else if (type === "separate" && this.field && !this.field.result) {
      const field = this.field;
      this.field = undefined; this.simple(field.instruction);
      this.field = {...field, result: true};
    } else if (type === "end" && this.field) {
      const field = this.field; this.field = undefined;
      if (!field.result) this.simple(field.instruction);
    } else throw new Error("Invalid or nested DOCX header/footer field");
  }
  instruction(text: string): void {
    if (!this.field || this.field.result || this.field.instruction.length + text.length > 256)
      throw new Error("Invalid DOCX header/footer field instruction");
    this.field.instruction += text;
  }
  endLine(): void {
    if (this.field) throw new Error("Unterminated DOCX header/footer field");
    this.add("\n");
  }
  finish(): void {
    if (this.field) throw new Error("Unterminated DOCX header/footer field");
  }
}

export function renderDocxStory(parts: readonly DocxStoryPart[], width: number, height: number, page: number, total: number): DocxStoryLine[] {
  const result: DocxStoryLine[] = [];
  let lines = new DocxStoryLines(width, height);
  for (const part of parts) {
    if (typeof part === "string") lines.add(part);
    else if ("field" in part) lines.add(String(part.field === "PAGE" ? page : total));
    else {
      result.push(...lines.lines.map(text => [{text, x: 0}]));
      const row: DocxStoryLine[] = [[]];
      let x = 0;
      for (const cell of part.row) {
        for (const [index, fragments] of renderDocxStory(cell.parts, cell.width, height - result.length * 15, page, total).entries())
          (row[index] ??= []).push(...fragments.map(fragment => ({text: fragment.text, x: x + fragment.x})));
        x += cell.width;
      }
      result.push(...row);
      if (result.length * 15 > height) throw new Error("DOCX header/footer does not fit on the page");
      lines = new DocxStoryLines(width, height - result.length * 15);
    }
  }
  result.push(...lines.lines.map(text => [{text, x: 0}]));
  return result;
}

export function docxStoryMargin(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  value = value.trim();
  const points = Number(value) / 20;
  if (!value || [...value].some(char => char < "0" || char > "9") || !Number.isFinite(points) || points > 14400)
    throw new Error("Invalid DOCX header/footer page margin");
  return points;
}

export function docxStoryTarget(kind: string, type: string | undefined, target: string | undefined, mode: string | undefined): string {
  if (!target || target.includes(":") || target.includes("\\") || mode && mode !== "Internal" ||
      !["http://schemas.openxmlformats.org/officeDocument/2006/relationships/", "http://purl.oclc.org/ooxml/officeDocument/relationships/"].some(prefix => type === prefix + kind))
    throw new Error(`Invalid DOCX ${kind} relationship`);
  return resolvePath("/word", decodeURIComponent(target)).slice(1);
}

/** Lines are bounded by the physical page, even when XML text arrives in chunks. */
export class DocxStoryLines {
  readonly lines: string[] = [];
  private line = "";
  private width = 0;
  private readonly font = PdfDocument.create().embedStandardFont("Helvetica");
  constructor(private readonly maximum: number, private readonly height: number) {
    if (maximum < 11) throw new Error("DOCX header/footer has no usable page width");
  }
  add(text: string): void {
    for (const character of text) {
      if (character === "\n") { this.endLine(); continue; }
      const char = character === "\t" ? " " : character;
      const width = this.font.widthOfTextAtSize(char, 11);
      if (this.width + width > this.maximum && this.line) {
        const space = this.line.lastIndexOf(" ");
        if (space > 0) {
          const tail = this.line.slice(space + 1);
          this.line = this.line.slice(0, space); this.endLine(); this.line = tail;
          this.width = this.font.widthOfTextAtSize(tail, 11);
        } else this.endLine();
      }
      this.line += char; this.width += width;
    }
  }
  endLine(): void {
    if ((this.lines.length + 1) * 15 > this.height) throw new Error("DOCX header/footer does not fit on the page");
    this.lines.push(this.line); this.line = ""; this.width = 0;
  }
}

export function docxStoryLayout(width: number, height: number, stories?: DocxStories, page = 1, total = 1) {
  if (!stories) return {left: 54, contentWidth: Math.max(1, width - 108), top: height - 72, bottom: 54, headerY: 0, footerY: 0, header: [], footer: []};
  const {margins} = stories;
  const selected = page === 1 && stories.first ? stories.first : page % 2 === 0 && stories.even ? stories.even : stories;
  const storyWidth = width - margins.left - margins.right;
  const contentWidth = stories.columnGap === undefined ? storyWidth : (storyWidth - stories.columnGap) / 2;
  if (stories.columnGap !== undefined && contentWidth < 18) throw new Error("Invalid DOCX columns: no usable column width");
  if (contentWidth < 11) throw new Error("DOCX header/footer leaves no usable body area");
  const header = renderDocxStory(selected.header, storyWidth, height, page, total);
  const footer = renderDocxStory(selected.footer, storyWidth, height, page, total);
  // Reserve the widest page number before placing body content.
  const headerLines = renderDocxStory(selected.header, storyWidth, height, Math.max(page, total), total).length;
  const footerLines = renderDocxStory(selected.footer, storyWidth, height, Math.max(page, total), total).length;
  const headerY = height - margins.header - 11;
  const footerY = margins.footer + 3 + Math.max(0, footer.length - 1) * 15;
  const top = Math.min(height - margins.top - 11, headerLines ? headerY - (headerLines - 1) * 15 - 20 : height - 11);
  const bottom = Math.max(margins.bottom, footerLines ? margins.footer + 3 + (footerLines - 1) * 15 + 20 : 3);
  if (top - bottom < 26 || header.length && headerY > height - 11 || footer.length && footerY > height - 11)
    throw new Error("DOCX header/footer leaves no usable body area");
  return {left: margins.left, contentWidth, top, bottom, headerY, footerY, header, footer};
}

const attribute = (element: XmlElement, name: string) => element.attributes.find(attr => attr.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {
  yield root;
  for (const child of root.children) yield* elements(child);
}

export function parseDocxStories(root: XmlElement, entries: Map<string, Uint8Array>, width: number, height: number): DocxStories | undefined {
  const sections = [...elements(root)].filter(element => element.localName === "sectPr");
  const references = sections.flatMap(section => section.children.filter(child => child.localName === "headerReference" || child.localName === "footerReference"));
  let columnGap: number | undefined;
  for (const section of sections) {
    const columns = section.children.filter(child => child.localName === "cols");
    if (columns.length > 1) throw new Error("Unsupported DOCX duplicate columns");
    for (const cols of columns) {
      const gap = docxColumnGap(attribute(cols, "num"), attribute(cols, "equalWidth"), attribute(cols, "sep"), attribute(cols, "space"), cols.children.length > 0);
      if (gap !== undefined) columnGap = gap;
    }
  }
  if (columnGap !== undefined) {
    if (sections.length !== 1 || [...elements(root)].some(element => element.localName === "pPr" && element.children.some(child => child.localName === "sectPr")))
      throw new Error("Unsupported DOCX columns in multiple or paragraph sections");
    for (const element of elements(root)) validateDocxColumnElement(element.localName, attribute(element, element.localName === "br" ? "type" : "val"));
  }
  if (!references.length && columnGap === undefined && !sections.some(section => section.children.some(child => child.localName === "pgMar"))) return undefined;
  if (sections.length !== 1) throw new Error("Unsupported DOCX page margins/header/footer in multiple sections");
  const section = sections[0]!;
  const settings = entries.get("word/settings.xml");
  const margins = section.children.filter(element => element.localName === "pgMar");
  if (margins.length > 1) throw new Error("Invalid duplicate DOCX page margins");
  const margin = margins[0];
  const stories: DocxStories = {...(columnGap === undefined ? {} : {columnGap}), header: [], footer: [], margins: {top: 72, bottom: 72, left: 72, right: 72, header: 36, footer: 36}};
  if (section.children.some(element => element.localName === "titlePg" && !["0", "false", "off"].includes(attribute(element, "val") ?? ""))) stories.first = {header: [], footer: []};
  if (settings && [...elements(parseXml(new TextDecoder().decode(settings)))].some(element => element.localName === "evenAndOddHeaders" && !["0", "false", "off"].includes(attribute(element, "val") ?? ""))) stories.even = {header: [], footer: []};
  for (const name of Object.keys(stories.margins) as (keyof DocxStories["margins"])[])
    stories.margins[name] = docxStoryMargin(margin && attribute(margin, name), stories.margins[name]);
  if (columnGap !== undefined && docxStoryMargin(margin && attribute(margin, "gutter"), 0)) throw new Error("Unsupported DOCX columns with a gutter");
  const relBytes = entries.get("word/_rels/document.xml.rels");
  const relationships = relBytes ? [...elements(parseXml(new TextDecoder().decode(relBytes)))].filter(element => element.localName === "Relationship") : [];
  const seen = new Set<string>();
  for (const reference of references) {
    const kind = reference.localName === "headerReference" ? "header" : "footer";
    const variant = attribute(reference, "type");
    if ((variant !== "default" && variant !== "first" && variant !== "even") || seen.has(`${kind}-${variant}`)) throw new Error(`Unsupported DOCX ${kind} variant`);
    seen.add(`${kind}-${variant}`);
    const selected = variant === "default" ? stories : stories[variant];
    if (!selected) continue;
    const id = attribute(reference, "id"), matching = relationships.filter(rel => id && attribute(rel, "Id") === id);
    if (matching.length !== 1) throw new Error(`Missing or invalid DOCX ${kind} relationship`);
    const rel = matching[0]!;
    const path = docxStoryTarget(kind, attribute(rel, "Type"), attribute(rel, "Target"), attribute(rel, "TargetMode"));
    const bytes = entries.get(path);
    if (!bytes) throw new Error(`Missing referenced DOCX ${kind}`);
    const story = parseXml(new TextDecoder().decode(bytes));
    if (story.localName !== (kind === "header" ? "hdr" : "ftr")) throw new Error(`Invalid DOCX ${kind} part`);
    const lines = new DocxStoryContent(width - stories.margins.left - stories.margins.right, height);
    const table = new DocxStoryTable(lines, width - stories.margins.left - stories.margins.right, height);
    const visit = (element: XmlElement) => {
      const content = table.cell ?? lines;
      if (element.localName === "pPr" || element.localName === "rPr") return;
      if (element.localName === "t") { content.add(element.text); return; }
      if (element.localName === "fldSimple") { content.simple(attribute(element, "instr") ?? ""); return; }
      if (element.localName === "fldChar") { content.marker(attribute(element, "fldCharType")); return; }
      if (element.localName === "instrText") { content.instruction(element.text); return; }
      if (element.localName === "br" || element.localName === "cr") {
        if (attribute(element, "type") && attribute(element, "type") !== "textWrapping") throw new Error(`Unsupported DOCX ${kind} break`);
        content.add("\n"); return;
      }
      if (element.localName === "tab") { content.add("\t"); return; }
      if (!table.open(element.localName, attribute(element, "w"), attribute(element, "type")) && !["hdr", "ftr", "p", "r", "bookmarkStart", "bookmarkEnd", "proofErr"].includes(element.localName))
        throw new Error(`Unsupported DOCX ${kind} content: ${element.localName}`);
      for (const child of element.children) visit(child);
      if (element.localName === "p") content.endLine();
      table.close(element.localName);
    };
    visit(story); lines.finish(); selected[kind] = lines.parts;
  }
  for (const page of [1, 2, 3]) docxStoryLayout(width, height, stories, page);
  return stories;
}
