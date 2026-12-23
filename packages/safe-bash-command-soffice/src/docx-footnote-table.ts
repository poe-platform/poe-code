import type {PagedStorage} from "@poe-code/safe-fs/storage";
import {IntegerTable} from "@poe-code/safe-fs/storage";
import {OfficeXml, type OfficeElement} from "./retained-office-xml.js";
import {docxStoryMargin} from "./docx-stories.js";
import {docxTableBorder, docxTableEdges, type DocxTableBorders} from "./docx-table-borders.js";
import {footnoteHeight, footnoteBaselines, type FootnoteLine} from "./docx-footnotes.js";

export type FootnoteCell = {column: number; first: boolean; last: boolean; end: boolean; widths: number[]; borders: DocxTableBorders};
export type FootnoteRow<Image = never> = {cells: FootnoteLine<Image>[][]; widths: number[]; borders: DocxTableBorders; first: boolean; last: boolean};

/** Retain cell membership by paragraph token; rows never accumulate in memory. */
export async function retainFootnoteTable(xml: OfficeXml, table: OfficeElement, storage: PagedStorage, signal: AbortSignal, maximum: number, cells: IntegerTable): Promise<void> {
  const value = async (element: OfficeElement, name: string) => {
    const range = await xml.attribute(element, name);
    if (!range) return undefined;
    if (range.length > 64) throw new Error("Invalid DOCX footnote table attribute");
    let text = "";
    for await (const bytes of xml.xml.value(range, true)) text += new TextDecoder().decode(bytes);
    return text;
  };
  const widths: number[] = [], borders: DocxTableBorders = {};
  let width = 0, lastRow = -1;
  for await (const row of xml.elements(table.open + 1, table.end, ["tr"])) lastRow = row.first;
  for await (const element of xml.elements(table.open + 1, table.end, ["tblPr", "tblGrid"])) {
    for (let index = element.open + 1; index < element.end; index++) {
      const token = await xml.token(index);
      if (token.kind !== "start-name") continue;
      const name = await xml.name(token.range);
      const child = (await xml.elements(index, element.end, [name], true, true).next()).value!;
      if (name === "tblW") {
        if (await value(child, "type") !== "dxa") throw new Error("Unsupported DOCX footnote table width");
        width = docxStoryMargin(await value(child, "w"), 0);
      } else if (name === "gridCol") {
        const size = docxStoryMargin(await value(child, "w"), 0);
        if (size <= 10.8 || widths.reduce((sum, n) => sum + n, size) > maximum) throw new Error("DOCX footnote table exceeds note width");
        widths.push(size);
      } else if (name === "tblLayout") {
        if (await value(child, "type") !== "fixed") throw new Error("Unsupported DOCX footnote table layout");
      } else if (docxTableEdges.includes(name as typeof docxTableEdges[number])) {
        borders[name as typeof docxTableEdges[number]] = docxTableBorder(await value(child, "val"), await value(child, "sz"), await value(child, "color"));
      } else if (name !== "tblBorders") throw new Error(`Unsupported DOCX footnote table property: ${name}`);
      index = child.open;
    }
  }
  if (!widths.length || Math.abs(widths.reduce((sum, n) => sum + n, 0) - width) > 0.01 || lastRow < 0) throw new Error("Invalid DOCX footnote table grid");
  let first = true;
  for await (const row of xml.elements(table.open + 1, table.end, ["tr"])) {
    let column = 0;
    for await (const cell of xml.elements(row.open + 1, row.end, ["tc"])) {
      if (column >= widths.length) throw new Error("Invalid DOCX footnote table row");
      let lastParagraph = -1;
      for await (const p of xml.elements(cell.open + 1, cell.end, ["p"])) lastParagraph = p.first;
      if (lastParagraph < 0) throw new Error("Invalid DOCX footnote table cell");
      for await (const property of xml.elements(cell.open + 1, cell.end, ["tcW"], true)) {
        if (await value(property, "type") !== "dxa" || docxStoryMargin(await value(property, "w"), 0) !== widths[column]) throw new Error("Invalid DOCX footnote table cell width");
      }
      for await (const p of xml.elements(cell.open + 1, cell.end, ["p"])) {
        signal.throwIfAborted();
        const descriptor: FootnoteCell = {column, widths, borders, first, last: row.first === lastRow, end: p.first === lastParagraph};
        const bytes = new TextEncoder().encode(JSON.stringify(descriptor));
        const position = await storage.append(bytes);
        await cells.set(BigInt(p.first * 2), BigInt(position));
        await cells.set(BigInt(p.first * 2 + 1), BigInt(bytes.length));
      }
      column++;
    }
    if (column !== widths.length) throw new Error("Invalid DOCX footnote table row");
    first = false;
  }
  // Paragraphs use the normal note validator. No other table structures are admitted.
  for (let index = table.open + 1; index < table.end; index++) {
    const token = await xml.token(index);
    if (token.kind !== "start-name") continue;
    const name = await xml.name(token.range);
    if (name === "p") {index = (await xml.elements(index, table.end, [name], true).next()).value!.end; continue;}
    if (!["tblPr", "tblGrid", "tblW", "tblLayout", "tblBorders", "gridCol", "tr", "tc", "tcPr", "tcW", ...docxTableEdges].includes(name)) throw new Error(`Unsupported DOCX footnote table content: ${name}`);
  }
}

/** The table occupies one note line per row; each cell retains its own lines. */
export function footnoteTableRow<Image>(cells: FootnoteLine<Image>[][], descriptor: FootnoteCell): Exclude<FootnoteLine<Image>, string> {
  const heights = cells.map(footnoteHeight);
  const topBorder = descriptor.borders[descriptor.first ? "top" : "insideH"]?.width ?? 0;
  const bottomBorder = descriptor.last ? descriptor.borders.bottom?.width ?? 0 : 0;
  const height = Math.max(...heights) + topBorder + bottomBorder;
  return {height, descent: height, runs: [], table: {cells, widths: descriptor.widths, borders: descriptor.borders, first: descriptor.first, last: descriptor.last}};
}

/** Map cell baselines into the reserved row, keeping shaping and borders local. */
export function* footnoteTableLines<Image>(row: FootnoteRow<Image>, top: number): Generator<{line: FootnoteLine<Image>; x: number; baseline: number}> {
  let x = 5.4;
  const border = row.borders[row.first ? "top" : "insideH"]?.width ?? 0;
  for (const [column, cell] of row.cells.entries()) {
    const baselines = footnoteBaselines(cell, 0);
    const first = cell[0];
    const ascent = first && typeof first !== "string" ? first.height - (first.descent ?? 0) : 15;
    const shift = top - border - ascent - (baselines[0] ?? 0);
    for (const [index, line] of cell.entries()) yield {line, x, baseline: baselines[index]! + shift};
    x += row.widths[column]!;
  }
}
