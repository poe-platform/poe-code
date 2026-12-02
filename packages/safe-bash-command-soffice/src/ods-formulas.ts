import { type Cell, type Workbook, SsconvertError } from "@poe-code/spreadsheet-engine";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import type { FormatProvider } from "@poe-code/spreadsheet-engine/codecs/types";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import { visitFormula } from "@poe-code/spreadsheet-engine/formulas/rewriting";
import { localReferenceRange } from "@poe-code/spreadsheet-engine/formulas/local-references";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/recalculation";
import { calcOdsValues } from "./ods-values.js";

/** Refresh arithmetic and numeric aggregates without reinterpreting Calc's other function caches. */
async function recalculateOds(book: Workbook, context: CapabilityContext): Promise<Workbook> {
  const preserved = new Map<string, Map<string, Cell>>();
  let work = 0;
  const maximum = context.limits.workbookWork ?? context.limits.cells * 32 + context.limits.inputBytes;
  const tick = () => {
    context.signal.throwIfAborted();
    if (++work > maximum) throw new SsconvertError("resource-limit", "ssconvert workbook work limit exceeded");
  };
  const sheets = book.sheets.map(sheet => {
    const saved = new Map<string, Cell>();
    preserved.set(sheet.id, saved);
    // A spill member's cache cannot stand in for the anchor's missing result.
    // Keep uncached groups intact so their scalar dependents see final values.
    const cachedGroups = new Set(sheet.cells.filter(cell => cell.cachedResult && cell.formula && cell.formulaGroup).map(cell => cell.formulaGroup));
    return { ...sheet, formulaGroups: sheet.formulaGroups?.filter(group => !cachedGroups.has(group.id)) ?? [],
      cells: sheet.cells.map(cell => {
        tick();
        if (cell.formulaGroup ? !cachedGroups.has(cell.formulaGroup) : !cell.cachedResult) return cell;
        let compatible = false;
        if (cell.formula && !cell.formulaGroup) {
          const parsed = parseExpression(cell.formula, { workbook: book, position: { sheet: sheet.id, row: cell.row, column: cell.column },
            signal: context.signal, maximumDepth: context.limits.formulaDepth, maximumLength: context.limits.inputBytes,
            maximumNodes: maximum - work, onWork: tick });
          if (parsed.ok) {
            let reference = false, unsupported = false, aggregate = false, nonnumeric = false;
            visitFormula(parsed.document.root, node => {
              tick();
              if (node.kind === "reference") {
                reference = true;
                if (node.first.workbook !== undefined || node.last?.workbook !== undefined) unsupported = true;
                // Calc's saved iterative result is not an ordinary numeric input.
                const range = localReferenceRange(book, node, parsed.document.position);
                if (range?.sheets.some(candidate => candidate.id === sheet.id)
                  && cell.row >= range.firstRow && cell.row <= range.lastRow
                  && cell.column >= range.firstColumn && cell.column <= range.lastColumn) unsupported = true;
              } else if (node.kind === "call") {
                aggregate = true;
                if (!["SUM", "MAX"].includes(node.name) || !node.args.length) unsupported = true;
              } else if (node.kind === "literal" && node.value.kind !== "number" && node.value.kind !== "error") nonnumeric = true;
              else if (node.kind === "name" || node.kind === "table-column") unsupported = true;
            });
            // Numeric constants can be edited without refreshing their saved
            // results, just like formulas that reference other cells.
            compatible = (reference || !nonnumeric) && !unsupported && !(aggregate && nonnumeric);
          }
        }
        if (compatible) return { ...cell, formulaDirty: true };
        if (!cell.formula && !cell.formulaGroup) return cell;
        // Removing protected expressions from this calculation also prevents
        // dirty arithmetic dependencies from queuing Calc-only dependents.
        saved.set(`${cell.row}:${cell.column}`, cell);
        const { formula: ignoredFormula, formulaGroup: ignoredGroup, formulaDirty: ignoredDirty, ...scalar } = cell;
        return { ...scalar, value: cell.cachedResult ?? cell.value };
      }) };
  });
  const calculated = await recalculateWorkbook({ ...book, sheets }, context, { force: false, queueVolatile: false });
  return { ...calculated, sheets: calculated.sheets.map((sheet, index) => ({ ...sheet,
    formulaGroups: book.sheets[index]!.formulaGroups ?? [],
    cells: sheet.cells.map(cell => preserved.get(sheet.id)!.get(`${cell.row}:${cell.column}`) ?? cell)
  })) };
}

/** Scalar sources stay retained; formula-bearing sources already require a workbook. */
export const calcOdsFormat: FormatProvider = { ...calcOdsValues, services: calcOdsValues.services.map(service => service.direction !== "read" ? service : {
  ...service,
  async read(bytes, context) { return recalculateOds(await service.read!(bytes, context), context); },
  async readSource(source, context) { return recalculateOds(await service.readSource!(source, context), context); },
  async readWorkbookSource(source, context) {
    const book = await service.readWorkbookSource!(source, context);
    return book && !("metadata" in book) ? recalculateOds(book, context) : book;
  }
}) };
