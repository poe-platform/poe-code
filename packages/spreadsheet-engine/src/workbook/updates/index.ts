import { SsconvertError, type CapabilityContext } from "../../contracts.js";
import { DEFAULT_SHEET_SIZE, type Cell, type CellRange, type FormulaGroup, type Workbook } from "@poe-code/spreadsheet-ast";
import { parseFormula, relocateFormula } from "./formula.js";
import { inferText } from "./inference.js";
import { dirtyWorkbook } from "./recalculation.js";

export function setCellText(book: Workbook, range: CellRange, text: string, context: CapabilityContext): Workbook {
  const updated = enterCellText(book, range, text, context);
  return dirtyWorkbook(updated, [range], context);
}

/** Conversion batches invalidate requested ranges; spill retirement also invalidates vacated cells. */
export function enterCellText(book: Workbook, range: CellRange, text: string, context: CapabilityContext): Workbook {
  context.signal.throwIfAborted();
  const sheet = book.sheets.find(sheet => sheet.id === range.sheet)!;
  const size = sheet.size ?? DEFAULT_SHEET_SIZE;
  range = { ...range, endRow: Math.min(range.endRow, size.rows - 1), endColumn: Math.min(range.endColumn, size.columns - 1) };
  const area = Math.max(0, range.endRow - range.startRow + 1) * Math.max(0, range.endColumn - range.startColumn + 1);
  // Admit before allocating or iterating over a whole row/column range.
  if (!Number.isSafeInteger(area) || area > context.limits.cells)
    throw new SsconvertError("resource-limit", "ssconvert cells limit exceeded");
  let projected = area;
  for (const existing of book.sheets) projected += existing.cells.length;
  for (const existing of book.detachedSheets ?? []) projected += existing.cells.length;
  for (const cell of sheet.cells)
    if (cell.row >= range.startRow && cell.row <= range.endRow && cell.column >= range.startColumn && cell.column <= range.endColumn) projected--;
  if (!Number.isSafeInteger(projected) || projected > context.limits.cells)
    throw new SsconvertError("resource-limit", "ssconvert workbook storage limit exceeded");
  const terminator = text.indexOf("\0");
  if (terminator >= 0) text = text.slice(0, terminator);
  const textFormat = sheet.cells.find(cell => cell.row === range.startRow && cell.column === range.startColumn)?.format === "@";
  const inferred = inferText(text, book, textFormat ? "@" : undefined);
  const singleIntroducer = text[0] === "@" || (text[0] === "+" || text[0] === "-") && text[1] !== text[0];
  const formulaText = textFormat ? undefined : text.startsWith("=") || text.startsWith("of:=") ? text : inferred.value.kind === "string" && singleIntroducer
    ? "=" + (text[0] === "-" ? text : text.slice(1)) : undefined;
  const names = [...book.names ?? []];
  const knownNames = new Set(names.map(name => `${name.sheet ?? ""}\0${name.name.toUpperCase()}`));
  const node = formulaText && formulaText.length > 1 ? parseFormula(formulaText, book, sheet.id, (name, scope) => {
    context.signal.throwIfAborted();
    const target = scope ?? sheet.id;
    if (!knownNames.has(`\0${name.toUpperCase()}`) && !knownNames.has(`${target}\0${name.toUpperCase()}`)) {
      knownNames.add(`${scope ?? ""}\0${name.toUpperCase()}`); names.push({ name, expression: "#NAME?", ...(scope === undefined ? {} : { sheet: scope }) });
    }
  }, { sheet: sheet.id, row: range.startRow, column: range.startColumn }, {
    signal: context.signal, maximumLength: context.limits.inputBytes,
    maximumNodes: context.limits.workbookWork ?? context.limits.inputBytes + context.limits.cells * 32
  }) : undefined;
  const retired = new Map<string, FormulaGroup>();
  for (const group of sheet.formulaGroups ?? []) {
    context.signal.throwIfAborted();
    const previous = group.range;
    if (group.kind !== "array" || previous.startRow > range.endRow || previous.endRow < range.startRow ||
      previous.startColumn > range.endColumn || previous.endColumn < range.startColumn) continue;
    const complete = range.startRow <= previous.startRow && range.endRow >= previous.endRow &&
      range.startColumn <= previous.startColumn && range.endColumn >= previous.endColumn;
    if (!group.dynamic && !complete) throw new SsconvertError("invalid-request", "Cannot change part of an array.");
    if (complete || range.startRow <= previous.startRow && range.startColumn <= previous.startColumn) retired.set(group.id, group);
  }
  // Only a single dynamic anchor entry retains spill semantics. Range entries
  // become independent cells, including complete replacements of legacy arrays.
  const replacement = node && range.startRow === range.endRow && range.startColumn === range.endColumn
    ? [...retired.values()].find(group => group.dynamic) : undefined;
  const formulaGroups = sheet.formulaGroups?.flatMap(group => !retired.has(group.id) ? [group] : group === replacement
    ? [{ id: group.id, kind: group.kind, dynamic: true, expression: formulaText!, range }] : []);
  const cells = sheet.cells.map(cell => {
    context.signal.throwIfAborted();
    if (!cell.formulaGroup || !retired.has(cell.formulaGroup)) return cell;
    const { formula: ignoredFormula, cachedResult: ignoredCachedResult, formulaDirty: ignoredFormulaDirty,
      formulaGroup: ignoredFormulaGroup, arrayStringLiterals: ignoredArrayStringLiterals,
      displayedText: ignoredDisplayedText, richText: ignoredRichText, ...retained } = cell;
    return { ...retained, value: { kind: "blank" as const } };
  });
  const positions = new Map(cells.map((cell, index) => [`${cell.row}:${cell.column}`, index]));
  const blankFormulaEntries = new Set<Cell>();
  for (let row = range.startRow; row <= range.endRow; row++) {
    context.signal.throwIfAborted();
    for (let column = range.startColumn; column <= range.endColumn; column++) {
      const key = `${row}:${column}`, index = positions.get(key);
      const previous = index === undefined ? undefined : cells[index];
      const cell: Cell = { row, column,
        ...(replacement ? { formulaGroup: replacement.id } : {}),
        ...(previous?.style === undefined ? {} : { style: previous.style }),
        ...(previous?.format === undefined ? {} : { format: previous.format }),
        ...(node ? { value: { kind: "blank" }, formula: relocateFormula(formulaText!, node, row - range.startRow, column - range.startColumn), formulaDirty: true }
          : inferred!) };
      if (node && (!previous || (previous.cachedResult ?? previous.value).kind === "blank")) blankFormulaEntries.add(cell);
      if (index === undefined) { positions.set(key, cells.length); cells.push(cell); }
      else cells[index] = cell;
    }
  }
  // Native merge cleanup precedes recalculation and skips formulas entered over blank values.
  for (const merge of sheet.merges ?? []) {
    if (merge.startRow > range.endRow || merge.endRow < range.startRow || merge.startColumn > range.endColumn || merge.endColumn < range.startColumn) continue;
    for (let index = 0; index < cells.length; index++) {
      const cell = cells[index]!;
      if (blankFormulaEntries.has(cell)) continue;
      if (cell.row >= merge.startRow && cell.row <= merge.endRow && cell.column >= merge.startColumn && cell.column <= merge.endColumn &&
        (cell.row !== merge.startRow || cell.column !== merge.startColumn)) {
        const { formula: ignoredFormula, cachedResult: ignoredCachedResult, formulaDirty: ignoredFormulaDirty,
          formulaGroup: ignoredFormulaGroup, displayedText: ignoredDisplayedText, richText: ignoredRichText, ...retained } = cell;
        cells[index] = { ...retained, value: { kind: "blank" } };
      }
    }
  }
  const updated = { ...book, ...(names.length ? { names } : {}), sheets: book.sheets.map(s => s.id === sheet.id
    ? { ...s, cells, ...(formulaGroups ? { formulaGroups } : {}) } : s) };
  // Clearing generated members also changes cells outside the requested edit.
  // Invalidate their consumers before conversion's ordinary batched invalidation.
  return dirtyWorkbook(updated, [...retired.values()].filter(group => group.dynamic).map(group => ({ ...group.range, sheet: sheet.id })), context);
}
