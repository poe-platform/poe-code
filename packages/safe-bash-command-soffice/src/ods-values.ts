import type { Cell, Workbook } from "@poe-code/spreadsheet-engine";
import type { FormatProvider } from "@poe-code/spreadsheet-engine/codecs/types";
import { odsFormat } from "@poe-code/spreadsheet-format-ods";

function calcCell(cell: Cell): Cell {
  // Calc imports explicitly formatted Boolean scalars as numbers. General
  // (including ODF logical styles) keeps the Boolean display and XLSX type.
  if (cell.value.kind !== "boolean" || cell.formula || cell.formulaGroup
    || !cell.format || cell.format.toLowerCase() === "general") return cell;
  return { ...cell, value: { kind: "number", value: cell.value.value ? 1 : 0 } };
}

function calcWorkbook(book: Workbook): Workbook {
  return { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(calcCell) })) };
}

export const calcOdsValues: FormatProvider = { ...odsFormat, services: odsFormat.services.map(service => service.direction !== "read" ? service : {
  ...service,
  async read(bytes, context) { return calcWorkbook(await service.read!(bytes, context)); },
  async readSource(source, context) { return calcWorkbook(await service.readSource!(source, context)); },
  async readWorkbookSource(source, context) {
    const book = await service.readWorkbookSource!(source, context);
    if (!book) return book;
    if (!("metadata" in book)) return calcWorkbook(book);
    return { ...book, async *cells(sheet) {
      for await (const cell of book.cells(sheet)) yield calcCell(cell);
    } };
  }
}) };
