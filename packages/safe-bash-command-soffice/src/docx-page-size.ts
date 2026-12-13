import { docxStoryMargin, type DocxStories } from "./docx-stories.js";
import type { XmlElement } from "@poe-code/safe-fs/xml";

export const docxPageNumberFormats = ["decimal", "lowerRoman", "upperRoman", "lowerLetter", "upperLetter"];

export function docxPageNumberStart(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  value = value.trim();
  const start = Number(value);
  if (!value || [...value].some(character => character < "0" || character > "9") || !Number.isSafeInteger(start) || start > 2147483647)
    throw new Error("Invalid DOCX page number start");
  return start;
}

/** DOCX page dimensions are twips; PDF's default user space is points. */
export function docxPageDimension(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  value = value.trim();
  if (!value || [...value].some(character => character < "0" || character > "9")) throw new Error("Invalid DOCX page dimension");
  const points = Number(value) / 20;
  if (!Number.isFinite(points) || points <= 0 || points > 14400) throw new Error("Invalid DOCX page dimension");
  return points;
}

export interface DocxPageSize {
  sectionIndex?: number;
  sectionType?: "oddPage" | "evenPage";
  width: number;
  height: number;
  orientation?: "portrait" | "landscape";
  margins?: DocxStories["margins"] | undefined;
  pageNumberStart?: number | undefined;
  pageNumberFormat?: string;
  lineNumberDistance?: number | undefined;
}

/** Only the qualified per-page, every-line mode enables painting. */
export function docxLineNumberDistance(attributes: Readonly<Record<string, string | undefined>>): number | undefined {
  if (attributes.countBy !== "1" || attributes.start !== "0" || attributes.restart !== "newPage") return undefined;
  const distance = attributes.distance?.trim();
  if (!distance || [...distance].some(character => character < "0" || character > "9")) return undefined;
  const twips = Number(distance);
  return Number.isSafeInteger(twips) && twips <= 288000 ? twips / 20 : undefined;
}

export const docxMarginNames = ["top", "bottom", "left", "right", "header", "footer"] as const;

export function sameDocxPageSize(first: DocxPageSize, second: DocxPageSize): boolean {
  return first.width === second.width && first.height === second.height &&
    docxMarginNames.every(name => first.margins?.[name] === second.margins?.[name]);
}

/** Section properties follow their content; walk backwards to resolve each block. */
export function docxPageSizes(document: XmlElement) {
  const sizes = new Map<XmlElement, DocxPageSize>(), pending = [document];
  const sections: DocxPageSize[] = [];
  let size: DocxPageSize = {width: 612, height: 792};
  while (pending.length) {
    const block = pending.pop()!;
    const section = block.localName === "sectPr" ? block : block.localName === "p"
      ? block.children.find(child => child.localName === "pPr")?.children.find(child => child.localName === "sectPr") : undefined;
    if (section) {
      const setting = section.children.find(child => child.localName === "pgSz");
      const attribute = (name: string) => setting?.attributes.find(entry => entry.localName === name && entry.namespace !== "http://www.w3.org/2000/xmlns/")?.value;
      const declarations = section.children.filter(child => child.localName === "pgMar");
      if (declarations.length > 1) throw new Error("Invalid duplicate DOCX page margins");
      const margins: DocxStories["margins"] = {top: 72, bottom: 72, left: 72, right: 72, header: 36, footer: 36};
      for (const name of docxMarginNames)
        margins[name] = docxStoryMargin(declarations[0]?.attributes.find(entry => entry.localName === name)?.value, margins[name]);
      const numbering = section.children.find(child => child.localName === "pgNumType");
      size = {margins, width: docxPageDimension(attribute("w"), 612), height: docxPageDimension(attribute("h"), 792),
        pageNumberStart: docxPageNumberStart(numbering?.attributes.find(entry => entry.localName === "start")?.value),
        pageNumberFormat: numbering?.attributes.find(entry => entry.localName === "fmt")?.value ?? "decimal"};
      const lineNumbering = section.children.find(child => child.localName === "lnNumType");
      if (lineNumbering) size.lineNumberDistance = docxLineNumberDistance(Object.fromEntries(lineNumbering.attributes.map(entry => [entry.localName, entry.value])));
      const type = section.children.find(child => child.localName === "type")?.attributes.find(entry => entry.localName === "val")?.value;
      if (type === "oddPage" || type === "evenPage") size.sectionType = type;
      sections.push(size);
    }
    if (block.localName === "p") sizes.set(block, size);
    else if (block.localName !== "sectPr") {
      if (block.localName === "tbl") sizes.set(block, size);
      pending.push(...block.children);
    }
  }
  sections.reverse().forEach((section, index) => { section.sectionIndex = index; });
  return sizes;
}
