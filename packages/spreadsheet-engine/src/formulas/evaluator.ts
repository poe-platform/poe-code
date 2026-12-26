import { precisionAsDisplayed } from "../formatting/number-format.js";
import { WORK_QUANTUM } from "../cooperative.js";
import { functionDescriptors } from "./function-descriptors.js";
import { snapshotRuntimeFunctions } from "./runtime-functions.js";
import { SsconvertError, type CapabilityContext, type Diagnostic } from "../contracts.js";
import { DEFAULT_SHEET_SIZE, MAX_SHEET_SIZE, snapshotWorkbook, type Cell, type CellValue, type FormulaGroup, type Sheet, type Workbook } from "@poe-code/spreadsheet-ast";
import { foldSheetName } from "@poe-code/spreadsheet-ast/case-fold";
import type { FormulaNode, ParsePosition } from "./ast.js";
import { parseExpression } from "./parser.js";
import { buildDependencyGraph, type CalculationRange } from "./dependencies.js";
import { parseNamedExpression, resolveFunctionName } from "./named-expressions.js";
import { resolveTableColumn } from "./table-columns.js";
import { localReferenceRange } from "./local-references.js";
import { resolveLabelReference } from "./label-references.js";
import { translateFormulaGroup } from "./workbook.js";
import { binary, blank, difference, error, numeric, numericResult, product, sum } from "./values.js";
import { snapshotRecords } from "@poe-code/spreadsheet-ast/model";
import { cellValueFormat } from "../workbook/value-format.js";
import type { ExternalFormulaRequest, FormulaRecalculationOptions } from "../formulas.js";
import type { Reference, Matrix, Value, ResumableFunctionHost } from "./functions/types.js";
import { callFunction } from "./functions/registry.js";
import { filter } from "./functions/lookup.js";
import { callConditionalMath } from "./functions/conditional-math.js";
import { matchNumber } from "./functions/text.js";
import { excelGrammar, indirectR1C1Grammar, gnumericGrammar } from "./conventions.js";

/** A calculation run owns its indexes, traversal state and caches. No host I/O. */
export function* recalculateWorkbookSteps(input: Workbook, context: CapabilityContext, options: boolean | FormulaRecalculationOptions = false, onDiagnostic?: (diagnostic: Diagnostic) => void,
  cellEvaluation?: { readonly changed?: ParsePosition; readonly target: ParsePosition | readonly ParsePosition[] | null;
    readonly tick?: () => void; readonly onCycle?: () => void },
  onEvaluate?: (position: ParsePosition) => void): Generator<void, Workbook> {
  context.signal.throwIfAborted();
  const force = typeof options === "boolean" ? options : options.force;
  if (context.runtimeFunctions !== undefined) context = { ...context, runtimeFunctions: snapshotRuntimeFunctions(context.runtimeFunctions) };
  input = snapshotWorkbook(input, context.limits);
  if (!force && !cellEvaluation && input.calculationMode === "manual" && !(typeof options === "object" && options.ignoreCalculationMode)) return input;
  const maximumWork = context.limits.workbookWork ?? context.limits.cells * 32 + context.limits.inputBytes;
  let checkpoint = 0;
  let work = 0, depth = 0, iterationRoot: Cell | undefined;
  const tick = () => {
    context.signal.throwIfAborted();
    cellEvaluation?.tick?.();
    if (++work > maximumWork) throw new SsconvertError("resource-limit", "ssconvert workbook work limit exceeded");
  };
  if (!cellEvaluation && input.fullPrecision !== false &&
    [...input.sheets, ...input.detachedSheets ?? []].every(sheet => !sheet.formulaGroups?.length && !sheet.cells.some(cell => cell.formula))) {
    // Retain the expression/graph scans' charges, then calculation's polling
    // and yield points, without allocating formula indexes for literal cells.
    for (let pass = 0; pass < 2; pass++) for (const sheet of input.sheets)
      for (let index = 0; index < sheet.cells.length; index++) tick();
    for (const sheet of input.sheets) for (let index = 0; index < sheet.cells.length; index++) {
      context.signal.throwIfAborted();
      tick();
      if (work - checkpoint >= WORK_QUANTUM) { checkpoint = work; yield; }
    }
    return input;
  }
  // Imported groups can describe cells absent from sparse storage. Admit before allocation.
  let cellCount = input.sheets.reduce((sum, sheet) => sum + sheet.cells.length, 0);
  const indexes = new Map<Sheet, Map<string, Cell>>();
  const ownedGroups = new Map<FormulaGroup, { range: FormulaGroup["range"] }>();
  const book: Workbook = { ...input, sheets: input.sheets.map(sheet => {
    const cells = new Map<string, Cell>();
    for (const cell of sheet.cells) cells.set(`${cell.row}:${cell.column}`, cell);
    // Snapshot admission guarantees unique coordinates. Overwrite keys in place and
    // append new keys: the original cells must remain the index's ordered prefix.
    for (const group of sheet.formulaGroups ?? []) {
      const dirty = force || sheet.cells.some(cell => cell.formulaGroup === group.id && cell.formulaDirty);
      if (!dirty && !sheet.cells.some(cell => cell.formulaGroup === group.id && cell.formula)) continue;
      const area = (group.range.endRow - group.range.startRow + 1) * (group.range.endColumn - group.range.startColumn + 1);
      if (area > context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert formula group limit exceeded");
      for (let row = group.range.startRow; row <= group.range.endRow; row++) for (let column = group.range.startColumn; column <= group.range.endColumn; column++) {
        tick(); const key = `${row}:${column}`, previous = cells.get(key);
        // A user edit removes group ownership, even inside the former spill.
        if (group.dynamic && previous && previous.formulaGroup !== group.id) continue;
        if (!previous && ++cellCount > context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert formula group limit exceeded");
        cells.set(key, { ...previous, row, column, value: previous?.value ?? blank, formulaGroup: group.id,
          formula: group.kind === "shared" ? translateFormulaGroup(group, { sheet: sheet.id, row, column }, context) : group.expression,
          arrayStringLiterals: group.arrayStringLiterals ?? false,
          formulaDirty: dirty });
      }
    }
    const expanded: Sheet = { ...sheet, cells: [...cells.values()], ...(sheet.formulaGroups ? {
      formulaGroups: sheet.formulaGroups.map(group => {
        const owned = { ...group }; ownedGroups.set(owned, owned); return owned;
      })
    } : {}) };
    indexes.set(expanded, cells);
    return expanded;
  }) };
  const fetchedCells = new Set<Cell>();
  for (const sheet of book.detachedSheets ?? []) {
    const cells = new Map<string, Cell>();
    for (const cell of sheet.cells) cells.set(`${cell.row}:${cell.column}`, cell);
    indexes.set(sheet, cells);
  }
  const results = new Map<Cell, CellValue>(), visiting = new Set<Cell>();
  const spillCells = new Set<Cell>();
  const calcCycles = new Set<Cell>();
  const iterationResults: { cell: Cell; change: number }[] = [];
  const functionEmptyValues = new WeakSet<CellValue>();
  // A non-invoked closure is an invalid cell value. Keep its callable metadata
  // private so published runtime-function callbacks retain their Value contract.
  const lambdas = new WeakMap<Value, { parameters: readonly string[]; requiredArguments: number; body: FormulaNode; locals: ReadonlyMap<string, Value> }>();
  // Identity preserves omission through local bindings without changing blank arithmetic.
  const omittedArgument: CellValue = { kind: "blank" };
  const cleared = new Set<Cell>(), tablePending = new Set<Cell>();
  const arrayKeys = new Map<Cell, string>();
  const expressions = new Map<Cell, FormulaNode>(), matrices = new Map<string, Value>();
  const arrayExpressions = new Map<FormulaGroup, FormulaNode>();
  const scalarLabels = new WeakMap<object, { node: Extract<FormulaNode, { kind: "reference" }>; position: ParsePosition }>();
  let activeCell: Cell | undefined;
  const dynamicCells = new Set<Cell>(), dynamicRanges = new Map<Cell, Map<string, CalculationRange>>();
  function trackRange(value: Value): void {
    if (!activeCell || value.kind !== "range") return;
    tick();
    let ranges = dynamicRanges.get(activeCell);
    if (!ranges) { ranges = new Map(); dynamicRanges.set(activeCell, ranges); }
    const key = JSON.stringify([value.sheets.map(sheet => sheet.id), value.firstRow, value.lastRow, value.firstColumn, value.lastColumn]);
    ranges.set(key, value);
  }
  function parse(source: string, position: ParsePosition, arrayStringLiterals = false): FormulaNode {
    tick();
    const parsed = parseExpression(source, { position, arrayStringLiterals, workbook: book, signal: context.signal, maximumDepth: context.limits.formulaDepth, maximumLength: context.limits.inputBytes, maximumNodes: maximumWork - work, onWork: tick });
    if (!parsed.ok) throw new SsconvertError("unsupported-feature", `Unsupported ssconvert feature: formula syntax at ${parsed.diagnostic.start}:${parsed.diagnostic.end}`);
    return parsed.document.root;
  }
  for (const sheet of book.sheets) for (const cell of sheet.cells) {
    tick();
    if (!cell.formula) continue;
    const group = sheet.formulaGroups?.find(group => group.id === cell.formulaGroup && group.kind === "array");
    if (group) arrayKeys.set(cell, `${sheet.id}:${group.id}`);
    // Array members share their group's expression, origin and string convention.
    // Keep this cache local to the calculation; shared formulas still parse per cell.
    const root = (group && arrayExpressions.get(group)) ?? parse(cell.formula, { sheet: sheet.id, row: group?.range.startRow ?? cell.row, column: group?.range.startColumn ?? cell.column }, cell.arrayStringLiterals);
    if (group) arrayExpressions.set(group, root);
    expressions.set(cell, root);
    if (work - checkpoint >= WORK_QUANTUM) { checkpoint = work; yield; }
  }
  type Calculation = Generator<CalculationRequest, Value, Value>;
  interface CalculationRequest { steps: Calculation; depth: number }
  interface EvaluationResult { value?: Value; end: number }
  let replay: { results: EvaluationResult[]; cursor: number };
  let suspended: { request: CalculationRequest; result: EvaluationResult } | undefined;

  // Function hosts are synchronous. Suspend at an actual cell read, retaining
  // completed expression calls so retrying a parent does not repeat RAND, host
  // callbacks, or earlier reads (including circular-reference seed values).
  function remember(run: () => Value): Value {
    const index = replay.cursor++;
    const result = replay.results[index] ??= { end: replay.cursor };
    if (result.value !== undefined) { replay.cursor = result.end; return result.value; }
    const value = run();
    result.value = value; result.end = replay.cursor;
    return value;
  }
  function suspend(steps: Calculation): Value {
    return remember(() => {
      const result = replay.results[replay.cursor - 1]!;
      suspended = { request: { steps, depth }, result };
      throw suspended;
    });
  }
  function* evaluateSteps(run: () => Value): Calculation {
    const results: EvaluationResult[] = [];
    while (true) {
      const previous = replay;
      replay = { results, cursor: 0 };
      let waiting: NonNullable<typeof suspended>;
      try { return run(); }
      catch (cause) {
        if (!suspended || cause !== suspended) throw cause;
        waiting = suspended; suspended = undefined;
      } finally { replay = previous; }
      waiting.result.value = yield waiting.request;
    }
  }
  function resume(steps: Generator<() => Value, Value, Value>): Value {
    return suspend((function* (): Calculation {
      // Retain loop state while individual synchronous operations are retried.
      let value: Value = blank;
      try {
        while (true) {
          const next = steps.next(value);
          if (next.done) return next.value;
          value = yield { steps: evaluateSteps(next.value), depth };
        }
      } finally { steps.return(blank); }
    })());
  }
  function* calculateSteps(cell: Cell, sheet: Sheet): Generator<void> {
    const stack = [{ steps: calculate(cell, sheet), depth: 0, value: blank as Value }];
    try {
      while (stack.length) {
        context.signal.throwIfAborted();
        const frame = stack[stack.length - 1]!;
        depth = frame.depth;
        const next = frame.steps.next(frame.value);
        if (next.done) {
          stack.pop();
          if (stack.length) stack[stack.length - 1]!.value = next.value;
        } else stack.push({ ...next.value, value: blank });
        if (work - checkpoint >= WORK_QUANTUM) { checkpoint = work; yield; }
      }
    } finally {
      // Closing on cancellation must unwind TABLE substitutions and visiting cells.
      for (let index = stack.length - 1; index >= 0; index--) stack[index]!.steps.return(blank);
      depth = 0;
    }
  }
  function read(sheet: Sheet, row: number, column: number, rowOffset = 0): CellValue {
    tick(); const cell = indexes.get(sheet)?.get(`${row}:${column}`);
    if (rowOffset && cell?.formula) {
      if (activeCell) dynamicCells.add(activeCell);
      const group = sheet.formulaGroups?.find(group => group.id === cell.formulaGroup && group.kind === "array");
      const source = { sheet: sheet.id, row: group?.range.startRow ?? row, column: group?.range.startColumn ?? column };
      const position = { ...source, row: source.row + rowOffset };
      const value = evaluate(expressions.get(cell) ?? parse(cell.formula, source, cell.arrayStringLiterals), position, Boolean(group));
      const output = group ? matrix(value) : undefined;
      return output ? output.rows[output.rows.length === 1 ? 0 : row - source.row]?.[(output.rows[0]?.length ?? 0) === 1 ? 0 : column - source.column] ?? error("#N/A") : scalar(value, position);
    }
    const value = cell ? suspend(calculate(cell, sheet)) as CellValue : blank;
    return typeof options === "object" && options.ignoreReferenceLineBreaks && !cell?.formula && !cell?.cachedResult && value.kind === "string"
      ? { ...value, value: value.value.replaceAll("\n", "") } : value;
  }
  function external(request: ExternalFormulaRequest): Value {
    tick();
    if (!context.externalReferences) return error("#REF!");
    const result = context.externalReferences.resolve(snapshotRecords(request, context.limits), context.signal);
    tick();
    if (result === undefined) return error("#REF!");
    const owned = snapshotRecords(result, context.limits);
    if (owned === null || typeof owned !== "object") throw new SsconvertError("invalid-request", "Invalid ssconvert external formula result");
    const rows = owned.kind === "array" ? owned.rows : [[owned]];
    if (!Array.isArray(rows) || rows.length === 0 || !Array.isArray(rows[0]) || rows[0].length === 0)
      throw new SsconvertError("invalid-request", "Invalid ssconvert external formula array");
    const columns = rows[0].length;
    if (rows.length * columns > context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
    const cells: Cell[] = [];
    for (let row = 0; row < rows.length; row++) {
      if (!Array.isArray(rows[row]) || rows[row]!.length !== columns)
        throw new SsconvertError("invalid-request", "Invalid ssconvert external formula array");
      for (let column = 0; column < columns; column++) { tick(); cells.push({ row, column, value: rows[row]![column]! }); }
    }
    const admitted = snapshotWorkbook({ sheets: [{ id: "external", name: "External", size: MAX_SHEET_SIZE, cells }] }, context.limits).sheets[0]!.cells;
    if (owned.kind !== "array") return admitted[0]!.value;
    return { kind: "matrix", rows: rows.map((row, index) =>
      row.map((_: unknown, column: number) => admitted[index * columns + column]!.value)) };
  }
  function reference(node: Extract<FormulaNode, { kind: "reference" }>, position: ParsePosition, labelAnchor = false): Value {
    if (node.label) {
      if (activeCell) dynamicCells.add(activeCell);
      const value = resolveLabelReference(book, node, position, read, tick, labelAnchor);
      if (!labelAnchor && value.kind === "range" && node.label.kind !== "radical" && node.label.semantics === "openformula" && !node.label.scalar)
        scalarLabels.set(value, { node: { ...node, label: { ...node.label, scalar: true } }, position });
      trackRange(value); return value;
    }
    const first = node.first, last = node.last ?? first;
    // External references never initiate host/file/network access.
    if (first.workbook !== undefined || last.workbook !== undefined) return external({ kind: "reference", first,
      ...(node.last ? { last: node.last } : {}), position });
    const range = localReferenceRange(book, node, position);
    const value: Value = range ? { kind: "range", ...range } : error("#REF!");
    if (activeCell && dynamicCells.has(activeCell)) trackRange(value);
    return value;
  }
  function indirectRange(node: FormulaNode, position: ParsePosition, names: Set<object>, depth = 0): Value {
    tick();
    if (depth > (context.limits.formulaDependencyDepth ?? Infinity)) throw new SsconvertError("resource-limit", "ssconvert formula dependency depth limit exceeded");
    if (node.kind === "table-column") {
      const resolved = resolveTableColumn(book, node, position, tick);
      return resolved ? reference(resolved, position) : error("#REF!");
    }
    if (node.kind === "reference") return reference(node, position);
    if (node.kind === "parentheses") return indirectRange(node.child, position, names, depth + 1);
    if (node.kind !== "name" || node.workbook !== undefined && node.workbook !== "") return error("#REF!");
    const sheet = node.workbook === "" && node.sheet === undefined ? undefined : node.sheet === undefined ? position.sheet : book.sheets.find(sheet => foldSheetName(sheet.name) === foldSheetName(node.sheet!))?.id;
    if (node.sheet !== undefined && sheet === undefined) return error("#REF!");
    const matches = (entry: NonNullable<Workbook["names"]>[number]) => entry.name === node.name;
    const name = book.names?.find(entry => entry.sheet === sheet && matches(entry)) ?? book.names?.find(entry => entry.sheet === undefined && matches(entry));
    if (!name || names.has(name)) return error("#REF!");
    return indirectRange(parseNamedExpression(name, book, parse, tick, context.limits.formulaDependencyDepth ?? Infinity, node.relocation), position, new Set([...names, name]), depth + 1);
  }
  function scalar(value: Value, position: ParsePosition): CellValue {
    // OpenFormula §5.10.4 selects at the formula position when the consumer
    // requests a scalar. Aggregate consumers retain the automatic range.
    const label = scalarLabels.get(value);
    if (label) {
      value = resolveLabelReference(book, label.node, label.position, read, tick);
      trackRange(value);
    }
    if (value.kind === "matrix") return value.rows[0]?.[0] ?? error("#VALUE!");
    if (value.kind === "set") return error("#VALUE!");
    if (value.kind !== "range") return value;
    if (value.sheets.length !== 1) return error("#VALUE!");
    let row = position.row, column = position.column;
    if (value.firstRow === value.lastRow && value.firstColumn === value.lastColumn) { row = value.firstRow; column = value.firstColumn; }
    else if (value.firstRow === value.lastRow && column >= value.firstColumn && column <= value.lastColumn) row = value.firstRow;
    else if (value.firstColumn === value.lastColumn && row >= value.firstRow && row <= value.lastRow) column = value.firstColumn;
    else return error("#VALUE!");
    return read(value.sheets[0]!, row, column);
  }
  function matrix(value: Value): Matrix {
    if (value.kind === "matrix") return value;
    if (value.kind !== "range") return { kind: "matrix", rows: [[value.kind === "set" ? error("#VALUE!") : value]] };
    return suspend(rangeMatrix(value)) as Matrix;
  }
  function* rangeMatrix(value: Reference): Calculation {
    const area = value.sheets.length * (value.lastRow - value.firstRow + 1) * (value.lastColumn - value.firstColumn + 1);
    if (area > context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation range limit exceeded");
    const rows: CellValue[][] = [];
    for (const sheet of value.sheets) for (let row = value.firstRow; row <= value.lastRow; row++) {
      const values: CellValue[] = [];
      for (let column = value.firstColumn; column <= value.lastColumn; column++) {
        values.push((yield { steps: evaluateSteps(() => read(sheet, row, column)), depth }) as CellValue);
      }
      rows.push(values);
    }
    return { kind: "matrix", rows };
  }
  function* storedRangeValues(value: Reference, onPosition?: (offset: number) => void): IterableIterator<CellValue> {
    for (const { sheet, row, column, offset } of storedRangePositions(value)) {
      onPosition?.(offset);
      yield read(sheet, row, column);
    }
  }
  function* storedRangePositions(value: Reference): IterableIterator<{ sheet: Sheet; row: number; column: number; offset: number }> {
    const width = value.lastColumn - value.firstColumn + 1;
    const area = (value.lastRow - value.firstRow + 1) * width;
    for (const [sheetIndex, sheet] of value.sheets.entries()) {
      tick();
      const index = indexes.get(sheet)!;
      if (area <= index.size) {
        for (let row = value.firstRow; row <= value.lastRow; row++) for (let column = value.firstColumn; column <= value.lastColumn; column++) {
          tick();
          if (index.has(`${row}:${column}`)) {
            yield { sheet, row, column, offset: sheetIndex * area + (row - value.firstRow) * width + column - value.firstColumn };
          }
        }
      } else {
        // Include temporary TABLE inputs and preserve matrix()'s evaluation order.
        const cells: Cell[] = [];
        for (const cell of index.values()) {
          tick();
          if (cell.row >= value.firstRow && cell.row <= value.lastRow && cell.column >= value.firstColumn && cell.column <= value.lastColumn) cells.push(cell);
        }
        cells.sort((a, b) => { tick(); return a.row - b.row || a.column - b.column; });
        for (const cell of cells) {
          yield { sheet, row: cell.row, column: cell.column, offset: sheetIndex * area + (cell.row - value.firstRow) * width + cell.column - value.firstColumn };
        }
      }
    }
  }
  function monetaryOperand(value: CellValue): CellValue {
    if (value.kind !== "string" || !value.value.includes("$")) return value;
    const number = matchNumber(value.value, { context, book, tick });
    return typeof number === "number" ? numericResult(number) : error("#VALUE!");
  }
  function mapBinary(op: string, a: Value, b: Value, position: ParsePosition, array: boolean): Value {
    const admission = { tick, maximum: context.limits.outputBytes };
    const apply = (left: CellValue, right: CellValue) => {
      if (["+", "-", "*", "/", "^", "EXCEL.^"].includes(op)) {
        left = monetaryOperand(left); right = monetaryOperand(right);
      }
      return binary(op, left, right, admission);
    };
    if (!array || a.kind !== "range" && a.kind !== "matrix" && b.kind !== "range" && b.kind !== "matrix") return apply(scalar(a, position), scalar(b, position));
    const x = matrix(a), y = matrix(b);
    const dimension = (a: number, b: number) => a === 1 ? b : b === 1 ? a : Math.min(a, b);
    const rows = dimension(x.rows.length, y.rows.length), columns = dimension(x.rows[0]?.length ?? 0, y.rows[0]?.length ?? 0);
    if (rows * columns > context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
    const at = (v: Matrix, r: number, c: number) => v.rows[v.rows.length === 1 ? 0 : r]?.[(v.rows[0]?.length ?? 0) === 1 ? 0 : c] ?? error("#N/A");
    return { kind: "matrix", rows: Array.from({ length: rows }, (_, r) => Array.from({ length: columns }, (_, c) => { tick(); return apply(at(x, r, c), at(y, r, c)); })) };
  }
  function evaluate(node: FormulaNode, position: ParsePosition, array = false, names = new Set<object>(), wantReference = true, aggregate = false, locals?: ReadonlyMap<string, Value>): Value {
    return remember(() => evaluateExpression(node, position, array, names, wantReference, aggregate, locals));
  }
  function evaluateExpression(node: FormulaNode, position: ParsePosition, array: boolean, names: Set<object>, wantReference: boolean, aggregate: boolean, locals?: ReadonlyMap<string, Value>): Value {
    tick();
    if (++depth > (context.limits.formulaDependencyDepth ?? Infinity)) { depth--; throw new SsconvertError("resource-limit", "ssconvert formula dependency depth limit exceeded"); }
    try {
      if (node.kind === "literal") return node.value;
      if (node.kind === "omitted") return blank;
      if (node.kind === "table-column") {
        const resolved = resolveTableColumn(book, node, position, tick);
        return resolved ? reference(resolved, position) : error("#REF!");
      }
      if (node.kind === "reference") {
        const value = reference(node, position);
        return !wantReference && !node.label && !node.last && node.first.row && node.first.column ? scalar(value, position) : value;
      }
      if (node.kind === "parentheses") {
        // A union wrapper is set syntax; extra grouping is scalar even through names.
        const grouped = !(node.child.kind === "binary" && node.child.op === "union");
        const value = evaluate(node.child, position, array, names, wantReference, aggregate && !grouped, locals);
        return aggregate && grouped && !array ? scalar(value, position) : value;
      }
      if (node.kind === "array") return { kind: "matrix", rows: node.rows.map(row => row.map(child => scalar(evaluate(child, position, array, names, undefined, undefined, locals), position))) };
      if (node.kind === "name") {
        const local = node.sheet === undefined && node.workbook === undefined ? locals?.get(node.name.toUpperCase()) : undefined;
        if (local !== undefined) return !wantReference && local.kind === "range" && local.firstRow === local.lastRow && local.firstColumn === local.lastColumn ? scalar(local, position) : local;
        if (node.workbook !== undefined && node.workbook !== "") return external({ kind: "name", workbook: node.workbook, name: node.name,
          ...(node.sheet !== undefined ? { sheet: node.sheet } : {}), position });
        const sheet = node.workbook === "" && node.sheet === undefined ? undefined : node.sheet === undefined ? position.sheet : book.sheets.find(s => foldSheetName(s.name) === foldSheetName(node.sheet!))?.id;
        if (node.sheet !== undefined && sheet === undefined) return error("#NAME?");
        const matches = (entry: NonNullable<Workbook["names"]>[number]) => entry.name === node.name;
        const name = book.names?.find(entry => entry.sheet === sheet && matches(entry)) ?? book.names?.find(entry => entry.sheet === undefined && matches(entry));
        if (!name || names.has(name)) return error("#NAME?");
        return evaluate(parseNamedExpression(name, book, parse, tick, context.limits.formulaDependencyDepth ?? Infinity, node.relocation), position, array, new Set([...names, name]), wantReference, aggregate);
      }
      if (node.kind === "unary") {
        const apply = (value: CellValue) => {
          if (value.kind === "error" || node.op === "+") return value;
          const n = numeric(monetaryOperand(value)); return n === undefined ? error("#VALUE!") : numericResult(node.op === "-" ? -n : n / 100);
        };
        const v = evaluate(node.child, position, array, names, undefined, undefined, locals);
        return array && (v.kind === "range" || v.kind === "matrix") ? { kind: "matrix", rows: matrix(v).rows.map(row => row.map(apply)) } : apply(scalar(v, position));
      }
      if (node.kind === "binary") {
        let a: Value;
        if (node.op === ":" && node.left.kind === "reference" && node.left.label && node.left.label.kind !== "radical" &&
          node.left.label.semantics === "openformula" && node.right.kind === "reference" && !node.right.label &&
          !node.right.last && node.right.first.row && node.right.first.column && node.right.first.workbook === undefined) {
          // Calc merges a textual label's anchor with a following ordinary cell
          // during tokenization, before selecting the label's data range. Keep
          // the original AST for serialization, dependencies and copy/move.
          a = reference(node.left, position, true);
        } else a = evaluate(node.left, position, array, names, node.op === "union" ? wantReference : true, aggregate && node.op === "union", locals);
        if (node.op === "union") {
          const b = evaluate(node.right, position, array, names, wantReference, aggregate, locals);
          if (wantReference) return { kind: "set", values: [a, b] };
          const rows: CellValue[][] = [];
          const collect = (value: Value) => {
            if (value.kind === "matrix") { for (const row of value.rows) rows.push([...row]); }
            else { const cell = scalar(value, position); rows.push([cell.kind === "blank" ? numericResult(0) : cell]); }
          };
          collect(a); collect(b); return { kind: "matrix", rows };
        }
        if (["intersection", "label-intersection", ":"].includes(node.op)) {
          const b = evaluate(node.right, position, array, names, node.op === "intersection" || undefined, undefined, locals);
          const labels = node.op === "label-intersection";
          if (labels) {
            if (a.kind === "error") return a;
            if (b.kind === "error") return b;
            if (node.left.kind !== "reference" || node.right.kind !== "reference" || !node.left.label || !node.right.label ||
              node.left.label.kind === "radical" || node.right.label.kind === "radical" || node.left.label.axis === node.right.label.axis)
              return error("#VALUE!");
          }
          const left: Reference[] = [], right: Reference[] = [];
          for (const [value, areas] of [[a, left], [b, right]] as const) {
            const pending = [value];
            while (pending.length) {
              tick();
              const area = pending.pop()!;
              if (node.op === "intersection" && area.kind === "set") {
                for (let i = area.values.length - 1; i >= 0; i--) pending.push(area.values[i]!);
              } else if (area.kind === "range" && area.sheets.length === 1) areas.push(area);
              else return area.kind === "error" ? area : error("#VALUE!");
            }
          }
          const intersection = node.op === "intersection" || labels;
          const values: Reference[] = [];
          for (const a of left) for (const b of right) {
            tick();
            if (a.sheets[0] !== b.sheets[0]) return error("#VALUE!");
            const r: Reference = { kind: "range", sheets: a.sheets, firstRow: (intersection ? Math.max : Math.min)(a.firstRow, b.firstRow), lastRow: (intersection ? Math.min : Math.max)(a.lastRow, b.lastRow), firstColumn: (intersection ? Math.max : Math.min)(a.firstColumn, b.firstColumn), lastColumn: (intersection ? Math.min : Math.max)(a.lastColumn, b.lastColumn) };
            if (r.firstRow > r.lastRow || r.firstColumn > r.lastColumn) continue;
            if (labels && (r.firstRow !== r.lastRow || r.firstColumn !== r.lastColumn)) return error("#VALUE!");
            // Keep each surviving area: overlapping union members count again.
            trackRange(r); values.push(r);
          }
          return values.length === 0 ? error("#NULL!") : values.length === 1 ? values[0]! : { kind: "set", values };
        }
        // Gnumeric arithmetic rejects left text before evaluating the right expression.
        if (!array || a.kind !== "range" && a.kind !== "matrix") {
          const left = scalar(a, position);
          if (left.kind === "error") return left;
          if (["+", "-", "*", "/", "^", "EXCEL.^"].includes(node.op) && numeric(monetaryOperand(left)) === undefined) return error("#VALUE!");
        }
        return mapBinary(node.op, a, evaluate(node.right, position, array, names, undefined, undefined, locals), position, array);
      }
      if (node.kind === "invoke" || node.name === "MAP" || node.name === "REDUCE" || node.name === "MAKEARRAY" || node.name === "SCAN") {
        const scan = node.kind === "call" && node.name === "SCAN";
        if (scan && node.args.length > 3) return error("#VALUE!");
        if (node.kind === "call" && node.args.length < 2) return error("#VALUE!");
        if (node.kind === "call" && node.name === "REDUCE" && node.args.length !== 3) return error("#VALUE!");
        if (node.kind === "call" && node.name === "MAKEARRAY" && node.args.length !== 3) return error("#VALUE!");
        const expression = node.kind === "invoke" ? node.callee : node.args[node.args.length - 1]!;
        const args = node.kind === "invoke" ? node.args : node.args.slice(0, -1);
        if (activeCell) dynamicCells.add(activeCell);
        const value = evaluate(expression, position, array, names, true, false, locals);
        const callee = lambdas.get(value);
        if (!callee) return value.kind === "error" ? value : error("#VALUE!");
        const argumentCount = scan ? 2 : args.length;
        if (argumentCount > callee.parameters.length || argumentCount < (node.kind === "invoke" ? callee.requiredArguments : callee.parameters.length) || args.length > 253) return error("#VALUE!");
        const parameters = callee.parameters;
        const scope = new Map(callee.locals);
        const body = callee.body;
        if (scan) {
          let accumulator: Value = args.length === 2 ? evaluate(args[0]!, position, true, names, true, false, locals) : numericResult(0);
          const source = evaluate(args[args.length - 1]!, position, true, names, true, false, locals);
          if (source.kind === "error") return source;
          if (source.kind === "set" || source.kind === "range" && source.sheets.length !== 1) return error("#VALUE!");
          const input = matrix(source);
          if (input.rows.length * (input.rows[0]?.length ?? 0) > context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
          const [state, item] = [...parameters], output: CellValue[][] = [];
          let textBytes = 0;
          for (const row of input.rows) {
            const values: CellValue[] = [];
            for (const value of row) {
              tick();
              scope.set(state!, accumulator);
              scope.set(item!, value);
              accumulator = evaluate(body, position, true, names, true, false, scope);
              // Each position retains one result; nested arrays cannot spill.
              if (accumulator.kind === "set" || accumulator.kind === "matrix" && (accumulator.rows.length !== 1 || accumulator.rows[0]?.length !== 1) ||
                accumulator.kind === "range" && (accumulator.sheets.length !== 1 || accumulator.firstRow !== accumulator.lastRow || accumulator.firstColumn !== accumulator.lastColumn)) accumulator = error("#CALC!");
              accumulator = scalar(accumulator, position);
              if (accumulator.kind === "blank") accumulator = numericResult(0);
              // Bound all retained prefixes, not just the final string.
              if (accumulator.kind === "string" || accumulator.kind === "byte-string") for (const character of accumulator.value) {
                tick(); const point = character.codePointAt(0)!;
                textBytes += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
                if (textBytes > context.limits.outputBytes) throw new SsconvertError("resource-limit", "ssconvert calculation text limit exceeded");
              }
              values.push(accumulator);
            }
            output.push(values);
          }
          return { kind: "matrix", rows: output };
        }
        if (node.kind === "call" && node.name === "MAKEARRAY") {
          const dimensions: number[] = [];
          for (const argument of args) {
            const value = scalar(evaluate(argument, position, false, names, false, false, locals), position);
            if (value.kind === "error") return value;
            const size = Math.trunc(numeric(value) ?? NaN);
            if (!Number.isFinite(size) || size < 1) return error("#VALUE!");
            dimensions.push(size);
          }
          const height = dimensions[0]!, width = dimensions[1]!;
          if (height > 1048576 || width > 16384) return error("#VALUE!");
          if (height * width > context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
          const [rowParameter, columnParameter] = [...parameters];
          // Retain the loop position and rows across cell reads. Only the current
          // callback replays; completed positions never traverse the loop again.
          return suspend((function* (): Calculation {
            const rows: CellValue[][] = [];
            for (let row = 1; row <= height; row++) {
              const values: CellValue[] = [];
              for (let column = 1; column <= width; column++) {
                tick();
                scope.set(rowParameter!, numericResult(row));
                scope.set(columnParameter!, numericResult(column));
                const value = yield { steps: evaluateSteps(() => evaluate(body, position, true, names, true, false, scope)), depth };
                // Each callback supplies one cell; do not silently truncate nested arrays.
                if (value.kind === "set" || value.kind === "matrix" && (value.rows.length !== 1 || value.rows[0]?.length !== 1) ||
                  value.kind === "range" && (value.sheets.length !== 1 || value.firstRow !== value.lastRow || value.firstColumn !== value.lastColumn)) return error("#CALC!");
                const result = (yield { steps: evaluateSteps(() => scalar(value, position)), depth }) as CellValue;
                values.push(result.kind === "blank" ? numericResult(0) : result);
              }
              rows.push(values);
            }
            return { kind: "matrix", rows };
          })());
        }
        if (node.kind === "call" && node.name === "REDUCE") {
          let accumulator = evaluate(args[0]!, position, true, names, true, false, locals);
          const source = evaluate(args[1]!, position, true, names, true, false, locals);
          if (source.kind === "error") return source;
          const values = matrix(source);
          const [state, item] = [...parameters];
          for (const row of values.rows) for (const value of row) {
            tick();
            scope.set(state!, accumulator);
            scope.set(item!, value);
            accumulator = evaluate(body, position, true, names, true, false, scope);
          }
          return accumulator;
        }
        if (node.kind === "call") {
          const inputs: Matrix[] = [];
          for (const arg of args) {
            const value = evaluate(arg, position, true, names, true, false, locals);
            if (value.kind === "error") return value;
            if (value.kind === "set" || value.kind === "range" && value.sheets.length !== 1) return error("#VALUE!");
            inputs.push(matrix(value));
          }
          const rows = inputs[0]!.rows.length, columns = inputs[0]!.rows[0]?.length ?? 0;
          if (inputs.some(input => input.rows.length !== rows || input.rows.some(row => row.length !== columns))) return error("#VALUE!");
          if (rows * columns > context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
          // Retain completed positions while callback evaluation or scalar reads suspend.
          return suspend((function* (): Calculation {
            const output: CellValue[][] = [];
            for (let row = 0; row < rows; row++) {
              const values: CellValue[] = [];
              for (let column = 0; column < columns; column++) {
                tick();
                let index = 0;
                for (const parameter of parameters) { tick(); scope.set(parameter, inputs[index++]!.rows[row]![column]!); }
                const value = yield { steps: evaluateSteps(() => evaluate(body, position, true, names, true, false, scope)), depth };
                // MAP returns one value per position; nested arrays cannot spill here.
                if (value.kind === "set" || value.kind === "matrix" && (value.rows.length !== 1 || value.rows[0]?.length !== 1) ||
                  value.kind === "range" && (value.sheets.length !== 1 || value.firstRow !== value.lastRow || value.firstColumn !== value.lastColumn)) {
                  values.push(error("#CALC!"));
                  continue;
                }
                const result = (yield { steps: evaluateSteps(() => scalar(value, position)), depth }) as CellValue;
                values.push(result.kind === "blank" ? numericResult(0) : result);
              }
              output.push(values);
            }
            return { kind: "matrix", rows: output };
          })());
        }
        let index = 0;
        for (const parameter of parameters) {
          // Arguments see the caller's scope, never previously bound parameters.
          const argument = args[index++];
          scope.set(parameter, !argument || argument.kind === "omitted" ? omittedArgument : evaluate(argument, position, array, names, true, false, locals));
        }
        return evaluate(body, position, array, names, wantReference, aggregate, scope);
      }
      // Local function values shadow other names; built-ins retain their normal dispatch.
      // Call spellings are normalized by importers, unlike native named expressions.
      const local = locals?.has(node.name);
      const named = !local && !context.runtimeFunctions?.[node.name] ? resolveFunctionName(book, node.name, position.sheet) : undefined;
      if (local || named) {
        const callee: FormulaNode = { kind: "name", name: local ? node.name : named!.name, start: node.start, end: node.end };
        return evaluate({ kind: "invoke", callee, args: node.args, start: node.start, end: node.end }, position, array, names, wantReference, aggregate, locals);
      }
      if (node.name === "LAMBDA") {
        if (node.args.length < 1 || node.args.length > 254) return error("#VALUE!");
        const parameters = new Set<string>();
        let requiredArguments = 0;
        for (const binding of node.args.slice(0, -1)) {
          if (binding.kind !== "name" || binding.sheet !== undefined || binding.workbook !== undefined) return error("#VALUE!");
          const name = binding.name.toUpperCase(), optional = name.startsWith("_XLOP.");
          // Excel declares optional parameters with _xlop but references them with _xlpm.
          const parameter = optional ? "_XLPM." + name.slice(6) : name;
          if (parameters.has(parameter)) return error("#VALUE!");
          parameters.add(parameter);
          if (!optional) requiredArguments = parameters.size;
        }
        const value = error("#VALUE!");
        lambdas.set(value, { parameters: [...parameters], requiredArguments, body: node.args[node.args.length - 1]!, locals: new Map(locals) });
        return value;
      }
      if (node.name === "ISOMITTED") {
        if (node.args.length !== 1) return error("#VALUE!");
        return { kind: "boolean", value: evaluate(node.args[0]!, position, array, names, true, false, locals) === omittedArgument };
      }
      if (node.name === "BYROW" || node.name === "BYCOL") {
        if (node.args.length !== 2) return error("#VALUE!");
        let callback = node.args[1]!;
        while (callback.kind === "parentheses") { tick(); callback = callback.child; }
        if (callback.kind !== "call" || callback.name !== "LAMBDA" || callback.args.length !== 2) return error("#VALUE!");
        const parameter = callback.args[0]!;
        if (parameter.kind !== "name" || parameter.sheet !== undefined || parameter.workbook !== undefined) return error("#VALUE!");
        const input = evaluate(node.args[0]!, position, true, names, true, false, locals);
        if (input.kind === "error") return input;
        const source = matrix(input).rows, byRow = node.name === "BYROW";
        const count = byRow ? source.length : source[0]?.length ?? 0;
        if (!count) return error("#CALC!");
        const results: CellValue[] = [];
        for (let index = 0; index < count; index++) {
          tick();
          const rows = byRow ? [source[index]!] : source.map(row => { tick(); return [row[index]!]; });
          const scope = new Map(locals);
          scope.set(parameter.name.toUpperCase(), { kind: "matrix", rows });
          const value = evaluate(callback.args[1]!, position, true, names, true, false, scope);
          if (value.kind === "set") return error("#CALC!");
          const output = matrix(value).rows;
          if (output.length !== 1 || output[0]!.length !== 1) return error("#CALC!");
          results.push(output[0]![0]!);
        }
        return { kind: "matrix", rows: byRow ? results.map(value => [value]) : [results] };
      }
      if (node.name === "LET") {
        if (node.args.length < 3 || node.args.length % 2 !== 1) return error("#VALUE!");
        const scope = new Map(locals);
        for (let index = 0; index < node.args.length - 1; index += 2) {
          const binding = node.args[index]!;
          if (binding.kind !== "name" || binding.sheet !== undefined || binding.workbook !== undefined) return error("#VALUE!");
          const value = evaluate(node.args[index + 1]!, position, array, names, true, false, scope);
          scope.set(binding.name.toUpperCase(), value);
        }
        return evaluate(node.args[node.args.length - 1]!, position, array, names, wantReference, aggregate, scope);
      }
      if (node.name === "SINGLE") {
        if (node.args.length !== 1) return error("#N/A");
        return scalar(evaluate(node.args[0]!, position, true, names, undefined, undefined, locals), position);
      }
      if (node.name === "IF" || node.name === "EXCEL.IF") {
        if (node.args.length < 1 || node.args.length > 3) return error("#N/A");
        if (array) {
          // func.c's array path evaluates precomputed arguments before element dispatch.
          let first = evaluate(node.args[0]!, position, true, names, false, undefined, locals);
          if (first.kind === "error") return first;
          if (first.kind === "string") {
            const text = first.value.toLowerCase();
            if (text !== "true" && text !== "false") return error("#VALUE!");
            first = { kind: "boolean", value: text === "true" };
          }
          const evaluated: Value[] = [];
          let shape: { height: number; width: number } | undefined;
          for (let index = 0; index < node.args.length; index++) {
            const value = index === 0 ? first : evaluate(node.args[index]!, position, true, names, false, undefined, locals);
            if (value.kind === "range" || value.kind === "matrix") {
              const height = value.kind === "range" ? value.sheets.length * (value.lastRow - value.firstRow + 1) : value.rows.length;
              const width = value.kind === "range" ? value.lastColumn - value.firstColumn + 1 : value.rows[0]?.length ?? 0;
              // Native IF requires identical areas. Excel selects over their union,
              // broadcasting singleton axes and padding unavailable elements with #N/A.
              if (node.name === "IF" && shape && (shape.height !== height || shape.width !== width)) return error("#VALUE!");
              shape = { height: Math.max(shape?.height ?? 0, height), width: Math.max(shape?.width ?? 0, width) };
            }
            evaluated.push(value);
          }
          if (evaluated.every(value => value.kind !== "range" && value.kind !== "matrix" && value.kind !== "set")) {
            const condition = scalar(evaluated[0]!, position);
            if (condition.kind === "error") return condition;
            if (condition.kind === "string" && !["true", "false"].includes(condition.value.toLowerCase())) return error("#VALUE!");
            const yes = condition.kind === "string" ? condition.value.toLowerCase() === "true" : (numeric(condition) ?? 0) !== 0;
            const branch = yes ? 1 : 2;
            return !node.args[branch] ? { kind: "boolean", value: yes } : node.args[branch]!.kind === "omitted" ? numericResult(0) : evaluated[branch]!;
          }
          const args = evaluated.map(value => matrix(value));
          const height = shape?.height ?? 1, width = shape?.width ?? 1;
          if (height * width > context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
          const at = (arg: Matrix, row: number, column: number): CellValue => arg.rows[arg.rows.length === 1 ? 0 : row]?.[(arg.rows[0]?.length ?? 0) === 1 ? 0 : column] ?? error("#N/A");
          return { kind: "matrix", rows: Array.from({ length: height }, (_, row) => Array.from({ length: width }, (_, column) => {
            tick(); const condition = at(args[0]!, row, column);
            if (condition.kind === "error") return condition;
            const number = condition.kind === "string" ? matchNumber(condition.value, { context, book, tick }) : numeric(condition);
            if (number === undefined) return error("#VALUE!");
            const yes = Number(number) !== 0;
            const branch = yes ? 1 : 2;
            if (!node.args[branch]) return { kind: "boolean", value: yes };
            if (node.args[branch]!.kind === "omitted") return numericResult(0);
            return at(args[branch]!, row, column);
          })) };
        }
        const condition = scalar(evaluate(node.args[0]!, position, false, names, undefined, undefined, locals), position);
        if (condition.kind === "error") return condition;
        // IF's optimized scalar path ignores value_get_as_bool's text error flag.
        const yes = condition.kind === "string" ? condition.value.toLowerCase() === "true" : (numeric(condition) ?? 0) !== 0;
        const branch = yes ? 1 : 2, child = node.args[branch];
        return child === undefined ? { kind: "boolean", value: yes } : child.kind === "omitted" ? numericResult(0) : evaluate(child, position, array, names, wantReference, undefined, locals);
      }
      if (node.name === "SUM" || node.name === "PRODUCT") return suspend(aggregateValues(node, position, array, names, locals));
      if (node.name === "GNUMERIC_VERSION") return node.args.length ? error("#N/A") : { kind: "string", value: "1.12.61" };
      if (node.name === "TABLE") return suspend(table(node.args, position, array));
      if (node.name === "RAND") {
        if (node.args.length) return error("#N/A");
        if (node.name === "RAND") {
          if (!context.random) throw new SsconvertError("capability-denied", "ssconvert RAND requires an explicit random source");
          const value = context.random.next(); tick();
          if (!Number.isFinite(value) || value < 0 || value >= 1) throw new SsconvertError("invalid-request", "Invalid ssconvert random result");
          return numericResult(value);
        }

      }
      const host: ResumableFunctionHost = {
        book, context, position, array, tick,
        ...(typeof options === "object" && options.dialect ? { dialect: options.dialect } : {}),
        ...(onDiagnostic === undefined ? {} : { diagnostic: onDiagnostic }),
        evaluate: (child, retainReference = wantReference, permitNonScalar = false, aggregate = false) => evaluate(child, position, array || permitNonScalar, names, retainReference, aggregate, locals),
        scalar: value => scalar(value, position), matrix, resume, storedRangePositions, storedRangeValues, read,
        cell: (sheet, row, column) => indexes.get(sheet)?.get(`${row}:${column}`),
        fetchCell: (sheet, row, column) => {
          tick();
          const index = indexes.get(sheet)!;
          const key = `${row}:${column}`, existing = index.get(key);
          if (existing) return existing;
          if (++cellCount > context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation cell limit exceeded");
          const cell: Cell = { row, column, value: blank };
          index.set(key, cell); (sheet.cells as Cell[]).push(cell); fetchedCells.add(cell);
          return cell;
        },
        indirect: (text, a1) => {
          // Imported Excel strings retain doubled apostrophes; native references keep backslash escaping.
          for (const grammar of a1 ? [gnumericGrammar, excelGrammar] : [indirectR1C1Grammar]) {
            const parsed = parseExpression(text, { grammar, position, workbook: book,
              signal: context.signal, maximumDepth: context.limits.formulaDepth, maximumLength: context.limits.inputBytes, maximumNodes: maximumWork - work, onWork: tick });
            if (parsed.ok) return indirectRange(parsed.document.root, position, new Set());
          }
          return error("#REF!");
        }
      };
      if (activeCell && ["INDIRECT", "EXCEL.INDIRECT", "OFFSET", "EXCEL.OFFSET", "INDEX", "EXCEL.INDEX", "CHOOSE"].includes(node.name)) dynamicCells.add(activeCell);
      const result = node.name === "EXCEL.FILTER" ? resume(filter(node.args, host))
        : callConditionalMath(node.name, node.args, host) ?? callFunction(node.name, node.args, host);
      if (result) {
        trackRange(result);
        if (result.kind === "range" && activeCell) dynamicCells.add(activeCell);
      }
      if (result !== undefined) {
        // Runtime matrices own explicit empties; built-in matrices can also carry
        // referenced blanks, so retain provenance on individual members only.
        if (result.kind === "matrix" && context.runtimeFunctions?.[node.name]) {
          for (const row of result.rows) for (const member of row) {
            tick();
            if (member.kind === "blank") functionEmptyValues.add(member);
          }
        }
        // Native function results retain explicit empty values; cell references become zero.
        if (result.kind === "blank") {
          // Error handlers pass blanks through internally, but their cell caches
          // use zero like a direct reference. Preserve explicit empty strings.
          if (node.name === "IFERROR" || node.name === "EXCEL.IFERROR" || node.name === "IFNA") return blank;
          const owned: CellValue = { kind: "blank" };
          functionEmptyValues.add(owned);
          return owned;
        }
        return result;
      }
      if (!Object.hasOwn(functionDescriptors, node.name)) return error("#NAME?");
      throw new SsconvertError("unsupported-feature", `Unsupported ssconvert feature: formula function ${node.name}`);
    } finally { depth--; }
  }
  function* aggregateValues(node: Extract<FormulaNode, { kind: "call" }>, position: ParsePosition, array: boolean, names: Set<object>, locals?: ReadonlyMap<string, Value>): Calculation {
    const values: number[] = [];
    let failure: CellValue | undefined;
    for (const arg of node.args) {
      const pending = [yield { steps: evaluateSteps(() => evaluate(arg, position, array, names, true, true, locals)), depth }];
      while (pending.length) {
        let value = pending.pop()!;
        if (value.kind === "set") {
          for (let index = value.values.length - 1; index >= 0; index--) pending.push(value.values[index]!);
          continue;
        }
        if (value.kind === "string" && typeof options === "object" && options.dialect === "calc") {
          failure ??= error("#VALUE!"); continue;
        }
        if (value.kind === "string" || value.kind === "boolean") {
          const number = numeric(value);
          if (number === undefined) { failure ??= error("#VALUE!"); continue; }
          value = numericResult(number);
        }
        if (value.kind === "range" && (value.lastRow - value.firstRow + 1) * (value.lastColumn - value.firstColumn + 1) * value.sheets.length >
          value.sheets.reduce((count, sheet) => count + indexes.get(sheet)!.size, 0)) {
          // Evaluate the entire sparse range before propagating its first error.
          let failed = false;
          for (const { sheet, row, column } of storedRangePositions(value)) {
            const item = (yield { steps: evaluateSteps(() => read(sheet, row, column)), depth }) as CellValue;
            if (failed) continue;
            if (item.kind === "error") { failure ??= item; failed = true; }
            else if (item.kind === "number") values.push(item.value);
          }
          continue;
        }
        const input = value;
        const output = (yield { steps: evaluateSteps(() => matrix(input)), depth }) as Matrix;
        let failed = false;
        for (const row of output.rows) for (const item of row) {
          if (failed) continue;
          tick();
          if (item.kind === "error") { failure ??= item; failed = true; }
          else if (item.kind === "number") values.push(item.value);
        }
      }
      if (failure) return failure;
    }
    return numericResult(node.name === "SUM" ? sum(values, tick) : product(values));
  }
  function* table(args: readonly FormulaNode[], position: ParsePosition, array: boolean): Calculation {
    const sheet = book.sheets.find(s => s.id === position.sheet);
    const group = sheet?.formulaGroups?.find(g => g.kind === "array" && g.range.startRow === position.row && g.range.startColumn === position.column);
    if (!sheet || !group || !array || args.length !== 2 || position.row < 1 || position.column < 1) return error("#REF!");
    // Preserve BIFF8 deleted input identity as TABLE(#REF!,...). Calc propagates
    // deleted references; this explicit marker extends Gnumeric's omission rule.
    for (let arg of args) {
      while (arg.kind === "parentheses") { tick(); arg = arg.child; }
      if (arg.kind === "literal" && arg.value.kind === "error" && arg.value.value === "#REF!") return error("#REF!");
    }
    const inputs = args.map(arg => {
      if (arg.kind !== "reference" || arg.last || !arg.first.row || !arg.first.column) return undefined;
      // gnumeric_table fetches raw input coordinates on ep->sheet, ignoring the
      // reference's sheet/workbook qualifier. It never evaluates these arguments.
      const value = localReferenceRange(book, { ...arg, first: { row: arg.first.row, column: arg.first.column } }, position);
      if (!value) return undefined;
      const index = indexes.get(sheet)!, key = `${value.firstRow}:${value.firstColumn}`;
      let cell = index.get(key);
      if (!cell) {
        tick();
        if (++cellCount > context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert formula group limit exceeded");
        cell = { row: value.firstRow, column: value.firstColumn, value: blank }; index.set(key, cell);
      }
      return cell;
    });
    const saved = new Map(results), savedMatrices = new Map(matrices), savedCurrent = new Map(currentValues), savedCleared = new Set(cleared), savedPending = new Set(tablePending), rows: CellValue[][] = [];
    const restoreInputs = () => {
      results.clear();
      for (const [cell, value] of saved) { tick(); results.set(cell, value); }
      currentValues.clear(); for (const [cell, value] of savedCurrent) currentValues.set(cell, value);
      cleared.clear(); for (const cell of savedCleared) cleared.add(cell);
      matrices.clear(); for (const [key, value] of savedMatrices) matrices.set(key, value);
      tablePending.clear(); for (const cell of savedPending) tablePending.add(cell);
    };
    const substitute = (input: Cell, value: CellValue) => {
      const queue = [input], seen = new Set<Cell>(queue);
      const sparseDependents: Cell[] = [];
      if (!sheet.cells.includes(input)) for (const [cell, range] of dependencyRanges) {
        tick();
        if (range.sheets.includes(sheet) && input.row >= range.firstRow && input.row <= range.lastRow && input.column >= range.firstColumn && input.column <= range.lastColumn) sparseDependents.push(cell);
      }
      for (let index = 0; index < queue.length; index++) {
        tick();
        for (const dependent of [...graph.dependents.get(queue[index]!) ?? [], ...index === 0 ? sparseDependents : []]) {
          tick();
          if (seen.has(dependent) || visiting.has(dependent) || inputs.includes(dependent)) continue;
          seen.add(dependent); queue.push(dependent);
          results.delete(dependent); cleared.delete(dependent); tablePending.add(dependent);
          const key = arrayKeys.get(dependent); if (key) matrices.delete(key);
        }
      }
      results.set(input, value);
    };
    try {
      for (let row = group.range.startRow; row <= group.range.endRow; row++) rows.push(Array.from({ length: group.range.endColumn - group.range.startColumn + 1 }, () => numericResult(0)));
      for (let column = group.range.endColumn; column >= group.range.startColumn; column--) {
        tick();
        if (!indexes.get(sheet)!.has(`${position.row - 1}:${column}`)) continue;
        restoreInputs();
        const x = (yield { steps: evaluateSteps(() => read(sheet, position.row - 1, column)), depth }) as CellValue;
        for (let row = group.range.endRow; row >= group.range.startRow; row--) {
          tick();
          if (!indexes.get(sheet)!.has(`${row}:${position.column - 1}`)) continue;
          restoreInputs();
          if (inputs[0]) substitute(inputs[0], x);
          const y = (yield { steps: evaluateSteps(() => read(sheet, row, position.column - 1)), depth }) as CellValue;
          if (inputs[1]) substitute(inputs[1], y);
          const result = (yield { steps: evaluateSteps(() => inputs[0] && inputs[1] ? read(sheet, position.row - 1, position.column - 1) : inputs[1] ? read(sheet, position.row - 1, column) : y), depth }) as CellValue;
          rows[row - position.row]![column - position.column] = result;
        }
      }
      return { kind: "matrix", rows };
    } finally {
      tablePending.clear(); for (const cell of savedPending) tablePending.add(cell);
      results.clear(); for (const [cell, value] of saved) results.set(cell, value);
      currentValues.clear(); for (const [cell, value] of savedCurrent) currentValues.set(cell, value);
      cleared.clear(); for (const cell of savedCleared) cleared.add(cell);
      matrices.clear(); for (const [key, value] of savedMatrices) matrices.set(key, value);
    }
  }
  function displayedPrecision(cell: Cell, value: CellValue): CellValue {
    const format = cell.format ?? cellValueFormat(cell);
    return book.fullPrecision === false && value.kind === "number" && format
      ? { ...value, value: precisionAsDisplayed(value.value, format, { book, context, tick }) } : value;
  }
  function spill(group: FormulaGroup, sheet: Sheet, anchor: Cell, output: Matrix): void {
    const index = indexes.get(sheet)!, oldRange = group.range;
    const rows = output.rows.length, columns = output.rows[0]?.length ?? 0;
    if (rows * columns > context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
    const range = { ...oldRange, endRow: oldRange.startRow + rows - 1, endColumn: oldRange.startColumn + columns - 1 };
    const size = sheet.size ?? DEFAULT_SHEET_SIZE;
    // Occupancy is a dependency too: removing a blocker must retry this spill.
    dynamicCells.add(anchor);
    trackRange({ kind: "range", sheets: [sheet], firstRow: range.startRow, lastRow: Math.min(range.endRow, size.rows - 1),
      firstColumn: range.startColumn, lastColumn: Math.min(range.endColumn, size.columns - 1) });
    let blocked = range.endRow >= size.rows || range.endColumn >= size.columns;
    for (const merge of sheet.merges ?? []) {
      tick();
      if (merge.startRow <= range.endRow && merge.endRow >= range.startRow && merge.startColumn <= range.endColumn && merge.endColumn >= range.startColumn) blocked = true;
    }
    for (let row = range.startRow; !blocked && row <= range.endRow; row++) for (let column = range.startColumn; column <= range.endColumn; column++) {
      tick(); const cell = index.get(`${row}:${column}`);
      if (cell && cell !== anchor && cell.formulaGroup !== group.id &&
        (cell.formulaGroup || cell.formula || cell.value.kind !== "blank" || cell.cachedResult && cell.cachedResult.kind !== "blank")) { blocked = true; break; }
    }
    const nextRange = blocked ? { ...oldRange, endRow: oldRange.startRow, endColumn: oldRange.startColumn } : range;
    // Retain formatting on vacated positions, but drop generated values and formulas.
    for (const cell of index.values()) {
      tick();
      if (cell === anchor || cell.formulaGroup !== group.id ||
        cell.row <= nextRange.endRow && cell.column <= nextRange.endColumn) continue;
      const { formula: ignoredFormula, formulaGroup: ignoredGroup, formulaDirty: ignoredDirty,
        cachedResult: ignoredCache, displayedText: ignoredText, richText: ignoredRichText, ...retained } = cell;
      const empty: Cell = { ...retained, value: blank };
      index.set(`${cell.row}:${cell.column}`, empty); spillCells.add(empty); results.set(cell, blank);
    }
    for (let row = nextRange.startRow; row <= nextRange.endRow; row++) for (let column = nextRange.startColumn; column <= nextRange.endColumn; column++) {
      tick(); const key = `${row}:${column}`, previous = index.get(key);
      if (!previous && ++cellCount > context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert formula group limit exceeded");
      const cell: Cell = previous?.formulaGroup === group.id ? previous : { ...previous, row, column, value: blank,
        formula: group.expression, formulaGroup: group.id, arrayStringLiterals: group.arrayStringLiterals ?? false };
      const raw = blocked ? error("#SPILL!") : output.rows[row - range.startRow]![column - range.startColumn]!;
      const value = displayedPrecision(cell, raw.kind === "blank" && !functionEmptyValues.has(raw) ? numericResult(0) : raw);
      results.set(cell, value); pending.add(cell); index.set(key, cell);
      expressions.set(cell, expressions.get(anchor)!); arrayKeys.set(cell, `${sheet.id}:${group.id}`);
    }
    ownedGroups.get(group)!.range = nextRange;
    // Include consumers of newly occupied or vacated cells, even if no cell existed
    // there when the static graph was built. Propagate only through their dependents.
    const changed: Cell[] = [];
    for (const [cell, reference] of dependencyRanges) {
      tick();
      if (arrayKeys.get(cell) === `${sheet.id}:${group.id}` || !reference.sheets.includes(sheet)) continue;
      if ([oldRange, range].some(area => area.startRow <= reference.lastRow && area.endRow >= reference.firstRow &&
        area.startColumn <= reference.lastColumn && area.endColumn >= reference.firstColumn)) changed.push(cell);
    }
    const invalidated = new Set<Cell>();
    for (let i = 0; i < changed.length; i++) {
      const cell = changed[i]!; tick();
      if (invalidated.has(cell) || visiting.has(cell)) continue;
      invalidated.add(cell); pending.add(cell); results.delete(cell); cleared.delete(cell);
      const key = arrayKeys.get(cell); if (key) matrices.delete(key);
      for (const dependent of graph.dependents.get(cell) ?? []) changed.push(dependent);
    }
  }
  function* calculate(cell: Cell, sheet: Sheet): Calculation {
    tick();
    const arrayGroup = sheet.formulaGroups?.find(group => group.dynamic && group.id === cell.formulaGroup);
    if (arrayGroup && (cell.row !== arrayGroup.range.startRow || cell.column !== arrayGroup.range.startColumn)) {
      const anchor = indexes.get(sheet)!.get(`${arrayGroup.range.startRow}:${arrayGroup.range.startColumn}`);
      if (anchor && pending.has(anchor)) yield { steps: calculate(anchor, sheet), depth };
    }
    const cached = results.get(cell); if (cached) return cached;
    if (cleared.has(cell)) return currentValues.get(cell) ?? cell.cachedResult ?? cell.value;
    if (!cell.formula || !pending.has(cell) && !tablePending.has(cell)) {
      const value = displayedPrecision(cell, cell.cachedResult ?? cell.value), format = cellValueFormat(cell);
      return value.kind === "number" && format !== undefined ? { ...value, format } : value;
    }
    if (visiting.has(cell)) {
      cellEvaluation?.onCycle?.();
      // Static dependencies include unused IF branches and label ranges. Retain
      // Calc's saved iterative results only after evaluation enters a cycle.
      if (typeof options === "object" && options.dialect === "calc" && cell.cachedResult) {
        let cycle = false;
        for (const member of visiting) {
          tick(); if (member === cell) cycle = true;
          if (cycle) calcCycles.add(member);
        }
        return cell.cachedResult;
      }
      if (book.iteration?.enabled) {
        // An overlapping cycle belongs to the earliest active caller.
        const path = [...visiting];
        if (!iterationRoot || path.indexOf(cell) < path.indexOf(iterationRoot)) iterationRoot = cell;
        return currentValues.get(cell) ?? cell.cachedResult ?? cell.value;
      }
      // dependent_eval clears NEEDS_RECALC even for a recursive cycle bottom.
      cleared.add(cell);
      return currentValues.get(cell) ?? cell.cachedResult ?? cell.value;
    }
    if (visiting.size >= (context.limits.formulaDependencyDepth ?? Infinity)) throw new SsconvertError("resource-limit", "ssconvert formula dependency depth limit exceeded");
    visiting.add(cell);
    const previousCell = activeCell;
    activeCell = cell;
    const group = sheet.formulaGroups?.find(g => g.id === cell.formulaGroup && g.kind === "array");
    const position = { sheet: sheet.id, row: group?.range.startRow ?? cell.row, column: group?.range.startColumn ?? cell.column };
    const node = expressions.get(cell) ?? parse(cell.formula, position);
    let result: CellValue = currentValues.get(cell) ?? cell.cachedResult ?? cell.value;
    const previous = result, iterationStart = iterationResults.length;
    try {
      let remaining = Math.max(1, book.iteration?.maximum ?? 0);
      while (true) {
        tick();
        const key = `${sheet.id}:${group?.id ?? ""}`;
        let value = group ? matrices.get(key) : undefined;
        if (!value) { onEvaluate?.(position); value = yield { steps: evaluateSteps(() => evaluate(node, position, Boolean(group))), depth }; if (group) matrices.set(key, value); }
        if (calcCycles.has(cell)) { result = cell.cachedResult ?? cell.value; break; }
        const evaluated = value;
        if (group?.dynamic) {
          const output = (yield { steps: evaluateSteps(() => matrix(evaluated)), depth }) as Matrix;
          spill(group, sheet, cell, output);
          result = results.get(cell)!;
          break;
        }
        const next = (yield { steps: evaluateSteps(() => {
          const output = group ? matrix(evaluated) : undefined;
          return output ? output.rows[output.rows.length === 1 ? 0 : cell.row - position.row]?.[(output.rows[0]?.length ?? 0) === 1 ? 0 : cell.column - position.column] ?? error("#N/A") : scalar(evaluated, position);
        }), depth }) as CellValue;
        const nonempty = displayedPrecision(cell, next.kind === "blank" && (value.kind === "range" || !functionEmptyValues.has(next)) ? numericResult(0) : next);
        if (iterationRoot !== cell) { result = nonempty; break; }
        const tolerance = book.iteration!.tolerance;
        const converged = difference(result, nonempty) < tolerance &&
          iterationResults.slice(iterationStart).every(entry => entry.change < tolerance);
        result = nonempty;
        currentValues.set(cell, result);
        if (converged || --remaining <= 0) { iterationRoot = undefined; break; }
        // Every dependency evaluated inside this cycle must see the next pass,
        // including completed inner cycles. Keep their latest values as seeds.
        for (const { cell: member } of iterationResults.splice(iterationStart)) {
          tick(); results.delete(member); cleared.delete(member);
        }
        matrices.clear();
      }
    } finally { visiting.delete(cell); activeCell = previousCell; }
    results.set(cell, result); currentValues.set(cell, result); cleared.add(cell);
    if (book.iteration?.enabled && visiting.size) iterationResults.push({ cell, change: difference(previous, result) });
    else if (!visiting.size) iterationResults.length = 0;
    return result;
  }
  const currentValues = new Map<Cell, CellValue>();
  const dependencyRanges: [Cell, CalculationRange][] = [];
  const graph = buildDependencyGraph(book, expressions, (node, position) => localReferenceRange(book, node, position), parse, tick, (cell, range) => dependencyRanges.push([cell, range]), context.limits.formulaDependencyDepth ?? Infinity);
  const pending = new Set<Cell>();
  const queue: Cell[] = [];
  const queueVolatile = typeof options === "boolean" || options.queueVolatile !== false;
  for (const cell of expressions.keys()) if (force || cell.formulaDirty || !cellEvaluation && queueVolatile && graph.volatile.has(cell)) { pending.add(cell); queue.push(cell); }
  if (cellEvaluation?.changed) {
    const position = cellEvaluation.changed;
    const sheet = book.sheets.find(sheet => sheet.id === position.sheet);
    const changed = sheet && indexes.get(sheet)?.get(`${position.row}:${position.column}`);
    if (changed) queue.push(changed);
  }
  for (let index = 0; index < queue.length; index++) for (const dependent of graph.dependents.get(queue[index]!) ?? []) {
    tick(); if (!pending.has(dependent)) { pending.add(dependent); queue.push(dependent); }
  }
  // Establish dirty spill extents before consumers of previously empty positions.
  if (!cellEvaluation) for (const sheet of book.sheets) for (const group of sheet.formulaGroups ?? []) if (group.dynamic) {
    const anchor = indexes.get(sheet)!.get(`${group.range.startRow}:${group.range.startColumn}`);
    if (anchor && pending.has(anchor)) yield* calculateSteps(anchor, sheet);
  }
  // All traversal order is invocation-local; source sheet/cell order is preserved.
  if (cellEvaluation) {
    const selected = cellEvaluation.target;
    for (const target of selected && "sheet" in selected ? [selected] : selected ?? []) {
      tick();
      const sheet = book.sheets.find(sheet => sheet.id === target.sheet);
      const cell = sheet && indexes.get(sheet)?.get(`${target.row}:${target.column}`);
      if (cell && sheet) yield* calculateSteps(cell, sheet);
    }
  } else for (const sheet of book.sheets) for (const cell of sheet.cells) {
    yield* calculateSteps(cell, sheet);
  }
  const dependencies = [...book.dependencies ?? []].filter(dependency => !dependency.dynamic || !book.sheets.some(sheet => sheet.id === dependency.dependent.sheet && sheet.cells.some(cell =>
    results.has(cell) && pending.has(cell) && cell.row >= dependency.dependent.startRow && cell.row <= dependency.dependent.endRow && cell.column >= dependency.dependent.startColumn && cell.column <= dependency.dependent.endColumn)));
  for (const sheet of book.sheets) for (const cell of sheet.cells) if (dynamicCells.has(cell)) {
    tick();
    const group = sheet.formulaGroups?.find(group => group.id === cell.formulaGroup && group.kind === "array");
    const dependent = { sheet: sheet.id, ...group?.range ?? { startRow: cell.row, endRow: cell.row, startColumn: cell.column, endColumn: cell.column } };
    for (const range of dynamicRanges.get(cell)?.values() ?? []) for (const precedent of range.sheets) {
      tick();
      dependencies.push({ dynamic: true, dependent, precedent: { sheet: precedent.id, startRow: range.firstRow, endRow: range.lastRow, startColumn: range.firstColumn, endColumn: range.lastColumn } });
    }
  }
  return snapshotWorkbook({ ...book, ...(dependencies.length || book.dependencies ? { dependencies } : {}), sheets: book.sheets.map((sheet, sheetIndex) => ({ ...sheet, cells: [...indexes.get(sheet)!.values()].map((cell, cellIndex) => {
    // Calculation only replaces or appends index entries, never deletes/reorders.
    // Read the original position before filtering out temporary generated cells.
    const original = input.sheets[sheetIndex]!.cells[cellIndex];
    if (!original && !spillCells.has(cell) && !pending.has(cell) && !fetchedCells.has(cell)) return undefined;
    if (spillCells.has(cell)) return cell;
    const result = results.get(cell);
    if (cellEvaluation && cell.formula && pending.has(cell) && !result) return { ...original ?? cell, formulaDirty: true };
    if (!cell.formula && book.fullPrecision === false) {
      const value = displayedPrecision(cell, cell.value);
      return { ...original ?? cell, value };
    }
    if (!result || !cell.formula || !pending.has(cell)) return original ?? cell;
    const { displayedText: ignoredDisplayedText, ...retained } = cell;
    // Function auto-formats apply to the expression result, not its operands.
    // Arithmetic and unitless functions therefore retain General formatting.
    let node = expressions.get(cell);
    while (node?.kind === "parentheses") { tick(); node = node.child; }
    if (!(typeof options === "object" && options.dialect === "calc") && result.kind === "number" && (!cell.format || cell.format === "General") &&
      node?.kind === "call" && functionDescriptors[node.name]?.flags.includes("GNM_FUNC_AUTO_DATE"))
      return { ...retained, format: "yyyy/mm/dd", value: result, cachedResult: result, formulaDirty: false };
    return { ...retained, value: result, cachedResult: result, formulaDirty: false };
  }).filter((cell): cell is Cell => cell !== undefined) })) }, context.limits);
}

/** Synchronous evaluator for numerical callbacks that require immediate values. */
export function recalculateWorkbook(...args: Parameters<typeof recalculateWorkbookSteps>): Workbook {
  const steps = recalculateWorkbookSteps(...args);
  let result = steps.next();
  while (!result.done) result = steps.next();
  return result.value;
}
