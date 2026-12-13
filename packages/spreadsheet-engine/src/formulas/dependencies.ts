import { SsconvertError } from "../contracts.js";
import type { Cell, NamedExpression, Sheet, Workbook } from "@poe-code/spreadsheet-ast";
import type { FormulaNode, ParsePosition } from "./ast.js";
import { foldSheetName } from "@poe-code/spreadsheet-ast/case-fold";
import { parseExpression } from "./parser.js";
import { parseNamedExpression, resolveFunctionName } from "./named-expressions.js";
import { resolveTableColumn } from "./table-columns.js";
import { indirectR1C1Grammar, gnumericGrammar } from "./conventions.js";
import { binary, numeric, numericResult } from "./values.js";
import { DEFAULT_SHEET_SIZE } from "@poe-code/spreadsheet-ast";
import type { CellValue } from "@poe-code/spreadsheet-ast";

export interface CalculationRange {
  readonly sheets: readonly Sheet[];
  readonly firstRow: number;
  readonly lastRow: number;
  readonly firstColumn: number;
  readonly lastColumn: number;
}
export interface DependencyGraph {
  readonly precedents: ReadonlyMap<Cell, ReadonlySet<Cell>>;
  readonly dependents: ReadonlyMap<Cell, ReadonlySet<Cell>>;
  readonly volatile: ReadonlySet<Cell>;
}
/** Static links include both IF branches; evaluation still visits only the selected branch. */
export function buildDependencyGraph(
  book: Workbook,
  roots: ReadonlyMap<Cell, FormulaNode>,
  resolve: (node: Extract<FormulaNode, { kind: "reference" }>, position: ParsePosition) => CalculationRange | undefined,
  parse: (source: string, position: ParsePosition, arrayStringLiterals?: boolean) => FormulaNode,
  tick: () => void,
  onRange?: (cell: Cell, value: CalculationRange) => void,
  maximumDepth = Infinity
): DependencyGraph {
  const precedents = new Map<Cell, Set<Cell>>(), dependents = new Map<Cell, Set<Cell>>(), volatile = new Set<Cell>();
  const coordinates = new Map<Sheet, Map<string, Cell[]>>();
  function cellsAt(sheet: Sheet, row: number, column: number): readonly Cell[] {
    tick();
    let index = coordinates.get(sheet);
    if (!index) {
      index = new Map();
      for (const cell of sheet.cells) {
        tick();
        const key = `${cell.row}:${cell.column}`, entries = index.get(key);
        if (entries) entries.push(cell); else index.set(key, [cell]);
      }
      coordinates.set(sheet, index);
    }
    return index.get(`${row}:${column}`) ?? [];
  }
  const link = (cell: Cell, precedent: Cell) => {
    tick();
    let parents = precedents.get(cell); if (!parents) { parents = new Set(); precedents.set(cell, parents); } parents.add(precedent);
    let children = dependents.get(precedent); if (!children) { children = new Set(); dependents.set(precedent, children); } children.add(cell);
  };
  const range = (cell: Cell, value: CalculationRange) => {
    tick(); onRange?.(cell, value);
    for (const sheet of value.sheets) {
      if (value.firstRow === value.lastRow && value.firstColumn === value.lastColumn) {
        for (const precedent of cellsAt(sheet, value.firstRow, value.firstColumn)) link(cell, precedent);
      } else for (const precedent of sheet.cells) {
        tick();
        if (precedent.row >= value.firstRow && precedent.row <= value.lastRow && precedent.column >= value.firstColumn && precedent.column <= value.lastColumn) link(cell, precedent);
      }
    }
  };
  function named(node: Extract<FormulaNode, { kind: "name" }>, position: ParsePosition): NamedExpression | undefined {
    if (node.workbook !== undefined && node.workbook !== "") return undefined;
    const sheet = node.workbook === "" && node.sheet === undefined ? undefined : node.sheet === undefined ? position.sheet : book.sheets.find(s => foldSheetName(s.name) === foldSheetName(node.sheet!))?.id;
    if (node.sheet !== undefined && sheet === undefined) return undefined;
    const matches = (name: NamedExpression) => name.name === node.name;
    return book.names?.find(name => name.sheet === sheet && matches(name)) ?? book.names?.find(name => name.sheet === undefined && matches(name));
  }
  // Construct only statically known ranges. Never evaluate functions or acquire host authority.
  function staticScalar(node: FormulaNode | undefined, position: ParsePosition, depth = 0): CellValue | undefined {
    tick();
    if (depth > maximumDepth) throw new SsconvertError("resource-limit", "ssconvert formula dependency depth limit exceeded");
    if (node?.kind === "literal") return node.value;
    if (node?.kind === "parentheses") return staticScalar(node.child, position, depth + 1);
    if (node?.kind === "reference") {
      const value = resolve(node, position);
      if (!value || value.sheets.length !== 1 || value.firstRow !== value.lastRow || value.firstColumn !== value.lastColumn) return undefined;
      const cell = cellsAt(value.sheets[0]!, value.firstRow, value.firstColumn)[0];
      return cell?.formulaDirty ? undefined : cell?.cachedResult ?? cell?.value ?? { kind: "blank" };
    }
    if (node?.kind === "binary" && ![":", "intersection", "union"].includes(node.op)) {
      const left = staticScalar(node.left, position, depth + 1), right = staticScalar(node.right, position, depth + 1);
      return left && right ? binary(node.op, left, right) : undefined;
    }
    if (node?.kind === "unary") {
      const value = staticScalar(node.child, position, depth + 1), n = value && numeric(value);
      return n === undefined ? undefined : numericResult(node.op === "-" ? -n : node.op === "%" ? n / 100 : n);
    }
    return undefined;
  }
  function staticRanges(node: FormulaNode, position: ParsePosition, names: Set<NamedExpression>, depth: number): readonly CalculationRange[] {
    tick();
    if (depth > maximumDepth) throw new SsconvertError("resource-limit", "ssconvert formula dependency depth limit exceeded");
    if (node.kind === "table-column") {
      const resolved = resolveTableColumn(book, node, position, tick);
      const value = resolved && resolve(resolved, position);
      return value ? [value] : [];
    }
    if (node.kind === "reference") { const value = resolve(node, position); return value ? [value] : []; }
    if (node.kind === "parentheses") return staticRanges(node.child, position, names, depth + 1);
    if (node.kind === "name") {
      const name = named(node, position);
      if (!name || names.has(name)) return [];
      return staticRanges(parseNamedExpression(name, book, parse, tick, maximumDepth, node.relocation), position, new Set([...names, name]), depth + 1);
    }
    if (node.kind === "call" && (node.name === "IF" || node.name === "EXCEL.IF" || node.name === "CHOOSE")) {
      const ranges: CalculationRange[] = [];
      for (const branch of node.args.slice(1, node.name === "CHOOSE" ? undefined : 3)) for (const value of staticRanges(branch, position, names, depth + 1)) { tick(); ranges.push(value); }
      return ranges;
    }
    if (node.kind === "call" && (node.name === "INDIRECT" || node.name === "EXCEL.INDIRECT")) {
      const text = staticScalar(node.args[0], position);
      const mode = node.args[1]?.kind === "omitted"
        ? { kind: "boolean" as const, value: node.name === "INDIRECT" } : staticScalar(node.args[1], position);
      if (text?.kind !== "string" || node.args[1] && (!mode || mode.kind !== "boolean" && mode.kind !== "number")) return [];
      const a1 = !mode || (mode.kind === "boolean" || mode.kind === "number") && Boolean(mode.value);
      const parsed = parseExpression(text.value, { grammar: a1 ? gnumericGrammar : indirectR1C1Grammar, position, workbook: book });
      return parsed.ok && ["reference", "table-column", "parentheses", "name"].includes(parsed.document.root.kind) ? staticRanges(parsed.document.root, position, names, depth + 1) : [];
    }
    if (node.kind === "call" && (node.name === "OFFSET" || node.name === "EXCEL.OFFSET") && node.args[0]) {
      const number = (node: FormulaNode | undefined) => { const value = staticScalar(node, position); return value && numeric(value); };
      const row = number(node.args[1]), column = number(node.args[2]);
      const height = node.args[3] ? number(node.args[3]) : undefined, width = node.args[4] ? number(node.args[4]) : undefined;
      if (row === undefined || column === undefined || node.args[3] && height === undefined || node.args[4] && width === undefined) return [];
      return staticRanges(node.args[0], position, names, depth + 1).flatMap(value => {
        tick();
        const firstRow = value.firstRow + Math.trunc(row), firstColumn = value.firstColumn + Math.trunc(column);
        const lastRow = firstRow + (height === undefined ? value.lastRow - value.firstRow + 1 : Math.trunc(height)) - 1;
        const lastColumn = firstColumn + (width === undefined ? value.lastColumn - value.firstColumn + 1 : Math.trunc(width)) - 1;
        return firstRow >= 0 && firstColumn >= 0 && lastRow >= firstRow && lastColumn >= firstColumn ? [{ ...value, firstRow, lastRow, firstColumn, lastColumn }] : [];
      });
    }
    if (node.kind !== "binary" || node.op !== ":" && node.op !== "intersection") return [];
    const left = staticRanges(node.left, position, names, depth + 1), right = staticRanges(node.right, position, names, depth + 1), ranges: CalculationRange[] = [];
    const intersection = node.op === "intersection";
    for (const a of left) for (const b of right) {
      tick();
      if (a.sheets.length !== 1 || b.sheets.length !== 1 || a.sheets[0] !== b.sheets[0]) continue;
      const value = { sheets: a.sheets, firstRow: (intersection ? Math.max : Math.min)(a.firstRow, b.firstRow), lastRow: (intersection ? Math.min : Math.max)(a.lastRow, b.lastRow), firstColumn: (intersection ? Math.max : Math.min)(a.firstColumn, b.firstColumn), lastColumn: (intersection ? Math.min : Math.max)(a.lastColumn, b.lastColumn) };
      if (value.firstRow <= value.lastRow && value.firstColumn <= value.lastColumn) ranges.push(value);
    }
    return ranges;
  }
  function visit(cell: Cell, root: FormulaNode, position: ParsePosition, names: Set<NamedExpression>) {
    const pending = [{ node: root, position, names, depth: 1 }];
    while (pending.length) {
      const { node, position, names, depth } = pending.pop()!;
      if (depth > maximumDepth) throw new SsconvertError("resource-limit", "ssconvert formula dependency depth limit exceeded");
      tick();
      if (node.kind === "call" && ["RAND", "NOW", "TODAY"].includes(node.name) || node.kind === "reference" && node.label && node.label.kind !== "radical") volatile.add(cell);
      if (node.kind === "table-column") for (const value of staticRanges(node, position, names, depth)) range(cell, value);
      if (node.kind === "reference") {
        const { label, ...anchor } = node;
        const value = resolve(anchor, position);
        if (value && label?.kind === "radical") {
          range(cell, value);
          for (const ref of label.preceding ?? []) {
            tick(); const member = resolve(ref, position);
            if (member) range(cell, member);
          }
          const data = label.data && resolve(label.data, position);
          if (data) range(cell, data);
        } else if (value && label && label.kind !== "radical") {
          // Any occupied cell can extend an automatic label's data area.
          // Share this conservative dependency with edit and solver paths;
          // staticScalar/staticRanges still cannot treat it as a fixed range.
          for (const sheet of value.sheets) {
            const size = sheet.size ?? DEFAULT_SHEET_SIZE;
            range(cell, { sheets: [sheet], firstRow: 0, firstColumn: 0, lastRow: size.rows - 1, lastColumn: size.columns - 1 });
            const pair = sheet.labelRanges?.find(pair => { tick(); return pair.axis === label.axis &&
              value.firstRow >= pair.labels.startRow && value.firstRow <= pair.labels.endRow &&
              value.firstColumn >= pair.labels.startColumn && value.firstColumn <= pair.labels.endColumn; });
            if (pair?.dataSheet !== undefined && pair.dataSheet !== sheet.id) {
              const data = [...book.sheets, ...book.detachedSheets ?? []].find(s => { tick(); return s.id === pair.dataSheet; });
              if (data) range(cell, { sheets: [data],
                firstRow: label.axis === "column" ? pair.data.startRow : value.firstRow,
                lastRow: label.axis === "column" ? pair.data.endRow : value.firstRow,
                firstColumn: label.axis === "column" ? value.firstColumn : pair.data.startColumn,
                lastColumn: label.axis === "column" ? value.firstColumn : pair.data.endColumn });
            }
          }
        } else if (value) range(cell, value);
      }
      if (node.kind === "call" && ["INDIRECT", "EXCEL.INDIRECT", "OFFSET", "EXCEL.OFFSET"].includes(node.name)) for (const value of staticRanges(node, position, names, depth)) range(cell, value);
      if (node.kind === "binary" && node.op === ":") for (const value of staticRanges(node, position, names, depth)) range(cell, value);
      if (node.kind === "call" || node.kind === "name" && (node.workbook === undefined || node.workbook === "")) {
        const name = node.kind === "call" ? resolveFunctionName(book, node.name, position.sheet) : named(node, position);
        if (name && !names.has(name)) {
          pending.push({ node: parseNamedExpression(name, book, parse, tick, maximumDepth, node.kind === "name" ? node.relocation : undefined), position, names: new Set([...names, name]), depth: depth + 1 });
        }
      }
      const children = node.kind === "unary" || node.kind === "parentheses" ? [node.child] : node.kind === "binary" ? [node.left, node.right] : node.kind === "invoke" ? [node.callee, ...node.args] : node.kind === "call" ? node.args : node.kind === "array" ? node.rows.flat() : [];
      for (let index = children.length - 1; index >= 0; index--) pending.push({ node: children[index]!, position, names, depth: depth + 1 });
    }
  }
  for (const sheet of book.sheets) for (const cell of sheet.cells) {
    tick(); const root = roots.get(cell); if (!root) continue;
    const group = sheet.formulaGroups?.find(g => g.id === cell.formulaGroup && g.kind === "array");
    const table = root.kind === "call" && root.name === "TABLE";
    if (!table) visit(cell, root, { sheet: sheet.id, row: group?.range.startRow ?? cell.row, column: group?.range.startColumn ?? cell.column }, new Set());
    // gnumeric_table_link dynamically links the row and column headers.
    if (group && table && group.range.startRow > 0 && group.range.startColumn > 0) {
      range(cell, { sheets: [sheet], firstRow: group.range.startRow - 1, lastRow: group.range.startRow - 1,
        firstColumn: group.range.startColumn, lastColumn: group.range.endColumn });
      range(cell, { sheets: [sheet], firstRow: group.range.startRow, lastRow: group.range.endRow,
        firstColumn: group.range.startColumn - 1, lastColumn: group.range.startColumn - 1 });
    }
    for (const declared of book.dependencies ?? []) {
      tick(); const dependent = declared.dependent;
      if (dependent.sheet !== sheet.id || cell.row < dependent.startRow || cell.row > dependent.endRow || cell.column < dependent.startColumn || cell.column > dependent.endColumn) continue;
      const precedent = declared.precedent, first = book.sheets.findIndex(s => s.id === precedent.sheet), last = book.sheets.findIndex(s => s.id === (precedent.endSheet ?? precedent.sheet));
      if (first >= 0 && last >= 0) range(cell, { sheets: book.sheets.slice(Math.min(first, last), Math.max(first, last) + 1), firstRow: precedent.startRow, lastRow: precedent.endRow, firstColumn: precedent.startColumn, lastColumn: precedent.endColumn });
    }
  }
  return { precedents, dependents, volatile };
}
