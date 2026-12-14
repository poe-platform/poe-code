// Based on Gnumeric 1.12.61 src/stf.c and src/stf-parse.c (GPL-2.0-or-later).
import { SsconvertError, type CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import { inferTextColumns } from "./text-values.js";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { parseFormula } from "@poe-code/spreadsheet-engine/workbook/updates/formula";
import { DEFAULT_SHEET_SIZE, MAX_SHEET_SIZE } from "@poe-code/spreadsheet-ast/model";
import { WORK_QUANTUM } from "@poe-code/spreadsheet-engine/cooperative";
import { readTextSource } from "./text-source.js";

function admit(bytes: Uint8Array, context: CapabilityContext) {
  context.signal.throwIfAborted();
  if (bytes.length > context.limits.inputBytes)
    throw new SsconvertError("resource-limit", "ssconvert input bytes limit exceeded");
}

import { decodeText } from "@poe-code/spreadsheet-engine/encoding/decode";

export function probeTextName(filename: string): boolean {
  const basename = filename.slice(filename.lastIndexOf("/") + 1);
  return ["csv", "tsv", "txt"].includes(basename.slice(basename.lastIndexOf(".") + 1).toLowerCase());
}

export async function probeText(bytes: Uint8Array, context: CapabilityContext): Promise<boolean> {
  admit(bytes, context);
  // Automatic import must leave the unambiguous SYLK ID signature to its opener,
  // including a misleading .csv/.txt name. Explicit CSV selection bypasses probes.
  if (bytes[0] === 73 && bytes[1] === 68 && bytes[2] === 59) return false;
  if (!bytes.length) return context.inputFilename !== undefined && probeTextName(context.inputFilename);
  const header = decodeText(bytes.subarray(0, 512));
  let index = 0;
  for (const c of header) {
    const n = c.codePointAt(0)!;
    if (!n) break;
    if (c === "\n" || c === "\t" || c === "\r" || c === "\ufeff" && index === 0) { index++; continue; }
    // GLib g_unichar_isprint excludes control, format, surrogate and unassigned categories.
    if (/[\p{Cc}\p{Cf}\p{Cn}\p{Cs}]/u.test(c)) return false;
    index++;
  }
  return true;
}

export function trimSpace(field: string): string {
  let start = 0, end = field.length;
  while (start < end && /[\p{Z}\u0009-\u000d]/u.test(field[start]!)) start++;
  while (end > start && /[\p{Z}\u0009-\u000d]/u.test(field[end - 1]!)) end--;
  return field.slice(start, end);
}

/** Use the same bounded decoder and scanner for buffered and range inputs. */
export async function readText(bytes: Uint8Array, context: CapabilityContext, encoding?: string): Promise<Workbook> {
  return readTextSource({ size: bytes.length, async read(offset, maximum) {
    return bytes.subarray(offset, offset + maximum);
  } }, context, encoding);
}

export async function finishTextImport(book: Workbook, cells: Cell[], row: number, column: number, maximumColumns: number, rowsExceeded: boolean, context: CapabilityContext): Promise<Workbook> {
  const rowCount = Math.min(MAX_SHEET_SIZE.rows, row + (column > 0 ? 1 : 0));
  const size = { ...DEFAULT_SHEET_SIZE };
  while (size.rows < rowCount && size.rows < MAX_SHEET_SIZE.rows) size.rows *= 2;
  while (size.columns < maximumColumns && size.columns < MAX_SHEET_SIZE.columns) size.columns *= 2;
  const colsExceeded = maximumColumns > MAX_SHEET_SIZE.columns;
  if (rowsExceeded) await context.diagnostic?.({ code: "text-rows-exceeded", severity: "warning",
    message: "There are more rows of data than there is room for in the sheet.  Extra rows will be ignored." });
  if (colsExceeded) await context.diagnostic?.({ code: "text-cols-exceeded", severity: "warning",
    message: "There are more columns of data than there is room for in the sheet.  Extra columns will be ignored." });
  if (rowsExceeded || colsExceeded) await context.diagnostic?.({ code: "text-dropped", severity: "warning",
    message: "Some data did not fit on the sheet and was dropped." });
  context.signal.throwIfAborted();
  const sizedBook = { ...book, sheets: [{ ...book.sheets[0]!, size }] };
  const parsedCells: Cell[] = [];
  let work = 0, formulas = false;
  for (const cell of cells) {
    work += 1 + (cell.value.kind === "string" ? cell.value.value.length : 0);
    if (work >= WORK_QUANTUM) { work = 0; await new Promise<void>(resolve => setTimeout(resolve, 0)); }
    context.signal.throwIfAborted();
    formulas ||= !!cell.formula;
    if (cell.value.kind !== "string") { parsedCells.push(cell); continue; }
    const field = cell.value.value;
    if (field.startsWith("=") && field.length > 1) {
      const unknown = {};
      try {
        if (parseFormula(field, sizedBook, "s1", () => { throw unknown; }, { sheet: "s1", row: cell.row, column: cell.column })) {
          parsedCells.push({ ...cell, value: { kind: "blank" }, formula: field, formulaDirty: true });
          formulas = true; continue;
        }
      } catch (error) { if (error !== unknown) throw error; }
    }
    parsedCells.push(cell);
  }
  const inferred = { ...sizedBook, sheets: [{ ...sizedBook.sheets[0]!, cells: await inferTextColumns(parsedCells, sizedBook, context, rowCount) }] };
  return formulas ? recalculateWorkbook(inferred, context) : inferred;
}

export async function readTextAssistant(_bytes: Uint8Array, context: CapabilityContext): Promise<Workbook> {
  context.signal.throwIfAborted();
  throw new SsconvertError("io", "E This importer can only be used with a GUI.");
}
