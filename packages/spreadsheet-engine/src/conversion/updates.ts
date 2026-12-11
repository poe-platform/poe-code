import { SsconvertError, type CapabilityContext, type ConversionRequest, type EngineConfig } from "../contracts.js";
import { snapshotWorkbook, updateWorkbook, type CellRange, type Workbook } from "@poe-code/spreadsheet-ast";
import { parseRangePrefix } from "../workbook/expressions.js";
import { enterCellText } from "../workbook/updates/index.js";
import { dirtyWorkbook } from "../workbook/updates/recalculation.js";
import { recalculateWithDiagnostics } from "../formulas/diagnostics.js";

/** apply_updates runs only for ordinary/clipboard loads, before exporter options. */
export async function applyConversionUpdates(book: Workbook, request: ConversionRequest, config: EngineConfig,
  context: CapabilityContext, checkpoint: () => void, sourceUri?: string): Promise<Workbook> {
  book = updateWorkbook(book, (request.updates ?? []).map(update => update.formula === undefined ? update : { ...update, formulaDirty: true }), context.limits);
  book = dirtyWorkbook(book, (request.updates ?? []).map(update => ({ sheet: update.sheet,
    startRow: update.row, endRow: update.row, startColumn: update.column, endColumn: update.column })), context);
  const changes: CellRange[] = [];
  for (const expression of request.updateExpressions ?? []) {
    checkpoint();
    let equal: number;
    let range;
    try {
      const parsed = parseRangePrefix(expression, book, sourceUri, true);
      equal = parsed.end;
      if (expression[equal] !== "=") throw new SsconvertError("invalid-request", "Invalid range specified.");
      // Keep the resolved target; sheet spans still apply one normalized rectangle.
      range = { sheet: parsed.range.sheet,
        startRow: parsed.range.startRow, endRow: parsed.range.endRow,
        startColumn: parsed.range.startColumn, endColumn: parsed.range.endColumn };
    } catch (error) {
      if (!(error instanceof SsconvertError) || error.code !== "invalid-request") throw error;
      throw new SsconvertError("invalid-request", `Failed to set cell ${expression}`);
    }
    book = config.cellText ? await config.cellText.setText(book, range, expression.slice(equal + 1), context)
      : enterCellText(book, range, expression.slice(equal + 1), context);
    checkpoint();
    if (config.cellText) book = snapshotWorkbook(book, context.limits);
    else changes.push(range);
    // Let timer-driven cancellation run during a long sequence of text edits.
    if (changes.length && changes.length % 32 === 0) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      context.signal.throwIfAborted();
    }
  }
  book = dirtyWorkbook(book, changes, context);
  if (request.updateExpressions !== undefined && book.calculationMode !== "manual") {
    book = config.formulas ? await config.formulas.recalculate(book, context, { force: false }) : await recalculateWithDiagnostics(book, context);
    checkpoint();
    book = snapshotWorkbook(book, context.limits);
  }
  return book;
}
