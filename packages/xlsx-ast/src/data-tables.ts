import { formatA1, parseA1, type FormulaGroup, type Workbook } from "@poe-code/spreadsheet-ast";
import { SsconvertError, type CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import type { Attributes } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import type { XmlElement } from "@poe-code/safe-fs/xml";

/** OOXML data tables use the same two input slots as the engine's TABLE array. */
export function readDataTable(node: XmlElement): string {
  const attr = (name: string) => node.attributes.find(a => a.localName === name)?.value;
  const flag = (name: string) => ["1", "true"].includes(attr(name) ?? "");
  const input = (name: string, deleted: string) => {
    if (flag(deleted)) return "#REF!";
    const cell = parseA1(attr(name) ?? "");
    if (!cell || cell.row >= 1048576 || cell.column >= 16384)
      throw new SsconvertError("invalid-request", "Invalid XLSX data-table input cell");
    return formatA1(cell.row, cell.column);
  };
  const first = input("r1", "del1");
  return `=TABLE(${flag("dt2D") || flag("dtr") ? first : ""},${flag("dt2D") ? input("r2", "del2") : flag("dtr") ? "" : first})`;
}

export function writeDataTable(group: FormulaGroup, sheet: string, book: Workbook, context: CapabilityContext): Attributes | undefined {
  const position = { sheet, row: group.range.startRow, column: group.range.startColumn };
  const parsed = parseExpression(group.expression, { position, workbook: book, signal: context.signal,
    maximumDepth: context.limits.formulaDepth, maximumNodes: context.limits.workbookNodes ?? context.limits.cells,
    maximumLength: context.limits.workbookTextBytes ?? context.limits.outputBytes });
  if (!parsed.ok) return undefined;
  let root = parsed.document.root;
  while (root.kind === "parentheses") root = root.child;
  if (root.kind !== "call" || root.name !== "TABLE") return undefined;
  const invalid = (): never => { throw new SsconvertError("unsupported-feature", "Cannot export XLSX data table without its border and input cells"); };
  if (root.args.length !== 2 || position.row < 1 || position.column < 1) invalid();
  const inputs = root.args.map(node => {
    while (node.kind === "parentheses") node = node.child;
    if (node.kind === "omitted" || node.kind === "literal" && node.value.kind === "blank") return undefined;
    if (node.kind === "literal" && node.value.kind === "error" && node.value.value === "#REF!") return { deleted: true };
    if (node.kind !== "reference" || node.label || node.last || !node.first.row || !node.first.column) return invalid();
    const row = node.first.row.value + (node.first.row.relative ? position.row : 0);
    const column = node.first.column.value + (node.first.column.relative ? position.column : 0);
    if (row < 0 || row >= 1048576 || column < 0 || column >= 16384) return invalid();
    return { address: formatA1(row, column) };
  });
  const first = inputs[0] ?? inputs[1];
  if (!first) return invalid();
  const second = inputs[0] && inputs[1];
  return { t: "dataTable", dt2D: second ? 1 : 0, dtr: inputs[0] && !second ? 1 : 0,
    r1: first.address, del1: first.deleted ? 1 : undefined,
    r2: second?.address, del2: second?.deleted ? 1 : undefined };
}
