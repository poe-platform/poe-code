import { docxLineGrid } from "./docx-line-grid.js";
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

// LibreOffice i18nutil/source/utility/paper.cxx (d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1).
// Writer's paper edges in 1/100mm, in PaperInfo table order. The first edge
// within 1.25pt wins, even when the other page dimension is custom.
const paperDimensions = [
  84100, 118900, 59400, 42000, 29700, 21000, 14800, 25000, 35300, 17600, 21590, 27940,
  35560, 43180, 12500, 22900, 32400, 16200, 11400, 11000, 22000, 18000, 27000, 28000,
  55880, 86360, 111760, 18415, 26670, 33020, 9843, 19050, 9208, 16510, 22543, 10478,
  24130, 11430, 26353, 12065, 18400, 26000, 13000, 14000, 20300, 25700, 36400, 18200,
  12800, 13970, 21519, 27517, 25400, 29210, 45800, 23000, 37783, 10000, 22860, 38100,
  22700, 35600, 30500, 48700, 32233, 33000, 20000, 10500, 30480, 7400, 5200, 3700,
  2600, 100000, 141400, 70700, 50000, 8800, 6200, 4400, 3100, 64800, 8100, 5700,
  45720, 60960, 91440, 121920, 15750, 17500, 19500, 19700, 27300, 33866, 14288, 15875,
];

/** DOCX page dimensions are twips; PDF's default user space is points. */
export function docxPageDimension(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  value = value.trim();
  if (!value || [...value].some(character => character < "0" || character > "9")) throw new Error("Invalid DOCX page dimension");
  const points = Number(value) / 20;
  if (!Number.isFinite(points) || points <= 0 || points > 14400) throw new Error("Invalid DOCX page dimension");
  const mm100 = Math.round(points * 2540 / 72);
  const paper = paperDimensions.find(edge => Math.abs(edge - mm100) < 44);
  return paper === undefined ? points : Math.round(paper * 1440 / 2540) / 20;
}

export interface DocxPageSize {
  lineGrid?: {pitch: number; lines: number; ruby?: number; character?: {width: number; snap: boolean}} | undefined;
  sectionIndex?: number;
  sectionType?: "continuous" | "oddPage" | "evenPage";
  width: number;
  height: number;
  orientation?: "portrait" | "landscape";
  columnCount?: number;
  columnSeparator?: boolean;
  columnGap?: number;
  columnGaps?: readonly number[];
  columnWidths?: readonly number[];
  margins?: DocxStories["margins"] | undefined;
  pageNumberStart?: number | undefined;
  pageNumberFormat?: string;
  lineNumbering?: {distance: number; interval: number; start: number; restart: "newPage" | "continuous" | "newSection"} | undefined;
}

/** Count every physical line; the interval only controls label painting. */
export function docxLineNumbering(attributes: Readonly<Record<string, string | undefined>>): DocxPageSize["lineNumbering"] {
  const restart = attributes.restart ?? "newPage";
  if (restart !== "newPage" && restart !== "continuous" && restart !== "newSection") return undefined;
  const authoredStart = attributes.start?.trim() ?? "0", start = Number(authoredStart);
  if (!authoredStart || [...authoredStart].some(character => character < "0" || character > "9") || !Number.isSafeInteger(start) || start < 0) return undefined;
  const countBy = attributes.countBy?.trim(), interval = Number(countBy);
  if (!countBy || [...countBy].some(character => character < "0" || character > "9") || !Number.isSafeInteger(interval) || interval <= 0) return undefined;
  // Writer imports an omitted distance as 0.5cm, rounded to 283 twips.
  const distance = attributes.distance?.trim() ?? "283";
  if (!distance || [...distance].some(character => character < "0" || character > "9")) return undefined;
  const twips = Number(distance);
  return Number.isSafeInteger(twips) && twips <= 288000 ? {distance: twips / 20, interval, start, restart} : undefined;
}

export const docxMarginNames = ["top", "bottom", "left", "right", "header", "footer"] as const;

export function sameDocxPageSize(first: DocxPageSize, second: DocxPageSize): boolean {
  return first.width === second.width && first.height === second.height &&
    docxMarginNames.every(name => first.margins?.[name] === second.margins?.[name]);
}

/** Continuous sections retain page geometry unless orientation or margins change. */
export function docxPageSizeStartsPage(previous: DocxPageSize, next: DocxPageSize): boolean {
  if ((previous.orientation ?? "portrait") !== (next.orientation ?? "portrait")) return true;
  return !sameDocxPageSize(previous, next) && (next.sectionType !== "continuous" ||
    docxMarginNames.some(name => previous.margins?.[name] !== next.margins?.[name]));
}

/** Section properties follow their content; walk backwards to resolve each block. */
export function docxPageSizes(document: XmlElement, asianSize = 12) {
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
      const grid = section.children.find(child => child.localName === "docGrid");
      size.lineGrid = docxLineGrid(grid?.attributes.find(entry => entry.localName === "type")?.value, grid?.attributes.find(entry => entry.localName === "linePitch")?.value, size, grid?.attributes.find(entry => entry.localName === "charSpace")?.value, asianSize);
      const lineNumbering = section.children.find(child => child.localName === "lnNumType");
      if (lineNumbering) size.lineNumbering = docxLineNumbering(Object.fromEntries(lineNumbering.attributes.map(entry => [entry.localName, entry.value])));
      const type = section.children.find(child => child.localName === "type")?.attributes.find(entry => entry.localName === "val")?.value;
      if (type === "continuous" || type === "oddPage" || type === "evenPage") size.sectionType = type;
      const orientation = attribute("orient");
      if (orientation === "portrait" || orientation === "landscape") size.orientation = orientation;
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

/** Writer getRenderer uses integer mm100; PDFWriter maps Y from a millipoint-truncated height. */
export function docxPdfPageGeometry(size: {width: number; height: number}) {
  const width = Math.round(size.width * 2540 / 72) * 72 / 2540;
  const height = Math.round(size.height * 2540 / 72) * 72 / 2540;
  return {width, height, offset: Math.trunc(height * 1000) / 1000 - size.height};
}
