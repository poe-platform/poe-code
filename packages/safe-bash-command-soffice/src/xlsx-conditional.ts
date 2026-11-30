import { formatA1, parseA1, type Cell, type Sheet, type Workbook } from "@poe-code/spreadsheet-engine";
import { SsconvertError, type CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { metadataNode, type MetadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { odfAttributes, odfChildren, odfObject } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { readXlsxDifferentialFill, readXlsxDifferentialFontColor } from "@poe-code/spreadsheet-format-xlsx/xlsx-styles";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import type { FormulaNode } from "@poe-code/spreadsheet-engine/formulas/ast";
import { excelGrammar, gnumericGrammar } from "@poe-code/spreadsheet-engine/formulas/conventions";
import { serializeExpression, serializeReference } from "@poe-code/spreadsheet-engine/formulas/serialization";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/recalculation";
import { printWork } from "@poe-code/spreadsheet-engine/rendering/print/pagination";

const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const extension = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main";
const excel = "http://schemas.microsoft.com/office/excel/2006/main";

/** Compute a single numeric population per rule, including each cell only once. */
function statisticalRule(rule: MetadataNode, cells: readonly Cell[], tick: () => void): ((cell: Cell) => boolean) | undefined {
  const { type } = rule.attributes;
  if (type !== "top10" && type !== "aboveAverage") return undefined;
  const unsupported = () => new SsconvertError("unsupported-feature", `Unsupported XLSX conditional formatting rule: ${type}`);
  const flag = (name: string, fallback = false): boolean => {
    const value = rule.attributes[name];
    if (value === undefined) return fallback;
    if (!["0", "1", "false", "true"].includes(value)) throw unsupported();
    return value === "1" || value === "true";
  };
  const numbers: number[] = [];
  for (const cell of cells) {
    tick();
    const value = cell.cachedResult ?? cell.value;
    if (value.kind === "number" && Number.isFinite(value.value)) numbers.push(value.value);
  }
  let threshold: number | undefined, below: boolean, equal: boolean;
  if (type === "top10") {
    const percent = flag("percent"), rank = Number(rule.attributes.rank);
    below = flag("bottom"); equal = true;
    if (!Number.isInteger(rank) || rank < 1 || rank > (percent ? 100 : 1000)) throw unsupported();
    // Calc floors percentage counts and includes every tie at the cutoff.
    const count = Math.min(numbers.length, percent ? Math.floor(numbers.length * rank / 100) : rank);
    numbers.sort((a, b) => { tick(); return below ? a - b : b - a; });
    threshold = numbers[count - 1];
  } else {
    below = !flag("aboveAverage", true); equal = flag("equalAverage");
    if (Number(rule.attributes.stdDev ?? 0) !== 0) throw unsupported();
    if (numbers.length) threshold = numbers.reduce((sum, value) => { tick(); return sum + value; }, 0) / numbers.length;
  }
  return cell => {
    const value = cell.cachedResult ?? cell.value;
    return threshold !== undefined && value.kind === "number" && Number.isFinite(value.value)
      && (equal && value.value === threshold || (below ? value.value < threshold : value.value > threshold));
  };
}

/** Keep implicit coordinates attached to the target when moving to the helper sheet. */
function bindCoordinates(node: FormulaNode, tick: () => void): FormulaNode {
  tick();
  if (node.kind === "call") return { ...node, args: !node.args.length && ["ROW", "COLUMN"].includes(node.name)
    ? [{ kind: "reference", start: node.start, end: node.end,
      first: { row: { relative: true, value: 0 }, column: { relative: true, value: 0 } } }]
    : node.args.map(child => bindCoordinates(child, tick)) };
  if (node.kind === "unary" || node.kind === "parentheses") return { ...node, child: bindCoordinates(node.child, tick) };
  if (node.kind === "binary") return { ...node, left: bindCoordinates(node.left, tick), right: bindCoordinates(node.right, tick) };
  if (node.kind === "array") return { ...node, rows: node.rows.map(row => row.map(child => bindCoordinates(child, tick))) };
  return node;
}

/** Evaluate retained OOXML conditional formulas before painting, without changing source styles. */
export async function xlsxConditionalSheets(book: Workbook, context: CapabilityContext): Promise<readonly Sheet[]> {
  const tick = printWork(context);
  const metadata = (book.unsupportedRecords ?? []).filter(record => ["theme", "dxfs"].includes(record.kind)).map(record => metadataNode(record.data, tick));
  const theme = metadata.find(node => node?.name === "theme");
  const dxfs = metadata.find(node => node?.name === "dxfs" && node.namespace === main)?.children;
  let helper = "__Calc_xlsx_conditions";
  while (book.sheets.some(sheet => sheet.name === helper || sheet.id === helper)) { tick(); helper += "_"; }
  const evaluations: Cell[] = [];
  const pending: { cell: Cell; rule: MetadataNode; overlay: Readonly<Record<string, string | number>>; format: string | undefined; font: MetadataNode | undefined }[] = [];
  const operators: Record<string, string> = { equal: "=", notEqual: "<>", lessThan: "<", lessThanOrEqual: "<=", greaterThan: ">", greaterThanOrEqual: ">=" };
  for (const sheet of book.sheets) {
    const groups: MetadataNode[] = [];
    for (const record of sheet.unsupportedRecords ?? []) {
      tick();
      if (!["conditionalFormatting", "extLst"].includes(record.kind)) continue;
      const node = metadataNode(record.data, tick);
      if (node?.name === "conditionalFormatting" && node.namespace === main) groups.push(node);
      if (node?.name === "extLst" && node.namespace === main) for (const ext of node.children) {
        for (const container of ext.children) if (container.name === "conditionalFormattings" && container.namespace === extension)
          groups.push(...container.children.filter(child => child.name === "conditionalFormatting" && child.namespace === extension));
      }
    }
    const rules = groups.flatMap(group => {
      const sqref = group.attributes.sqref ?? group.children.find(node => node.name === "sqref" && node.namespace === excel)?.text ?? "";
      const ranges = sqref.split(" ").filter(Boolean).map(range => {
        tick();
        const [first, last] = range.split(":");
        return { first: parseA1(first!), last: parseA1(last ?? first!) };
      });
      return group.children.filter(rule => rule.name === "cfRule" && rule.namespace === group.namespace)
        .map(rule => ({ rule, ranges }));
    }).sort((a, b) => Number(a.rule.attributes.priority) - Number(b.rule.attributes.priority));
    for (const { rule, ranges } of rules) {
      tick();
      const operator = operators[rule.attributes.operator ?? ""], type = rule.attributes.type;
      if (!ranges.length || !["top10", "aboveAverage", "expression", "containsText"].includes(type ?? "") && (type !== "cellIs" || !operator && !["between", "notBetween"].includes(rule.attributes.operator ?? ""))) continue;
      const cells = sheet.cells.filter(cell => {
        tick();
        return ranges.some(range => {
          tick();
          return cell.row >= range.first.row && cell.row <= range.last.row && cell.column >= range.first.column && cell.column <= range.last.column;
        });
      });
      const statistical = statisticalRule(rule, cells, tick);
      const formulas = rule.children.filter(node => node.name === "formula" && node.namespace === main || node.name === "f" && node.namespace === excel);
      if (!statistical && !formulas[0]) continue;
      const dxf = rule.children.find(node => node.name === "dxf" && node.namespace === extension) ?? dxfs?.[Number(rule.attributes.dxfId)];
      const foreground = dxf ? readXlsxDifferentialFontColor(dxf, theme) : undefined;
      const overlay = { ...(dxf ? readXlsxDifferentialFill(dxf, theme) : {}), ...(foreground === undefined ? {} : { Fore: foreground }) };
      const format = dxf?.children.find(node => node.name === "numFmt" && node.namespace === main)?.attributes.formatCode;
      const base = ranges[0]!.first, address = formatA1(base.row, base.column);
      const expression = statistical ? undefined : type === "expression" || type === "containsText" ? formulas[0]!.text : operator ? `${address}${operator}(${formulas[0]!.text})` : formulas[1]
        ? `${rule.attributes.operator === "notBetween" ? "NOT" : ""}(AND(${address}>=(${formulas[0]!.text}),${address}<=(${formulas[1].text})))` : undefined;
      if (!statistical && !expression) continue;
      const parsed = expression ? parseExpression("=" + expression, { grammar: excelGrammar, workbook: book, position: { sheet: sheet.id, ...base },
        signal: context.signal, onWork: tick, maximumDepth: context.limits.formulaDepth }) : undefined;
      if (parsed && !parsed.ok) throw new Error("Invalid XLSX conditional formula");
      const document = parsed?.ok ? { ...parsed.document, root: bindCoordinates(parsed.document.root, tick) } : undefined;
      for (const cell of cells) {
        tick();
        const position = { sheet: sheet.id, row: cell.row, column: cell.column };
        const formula = document ? serializeExpression({ ...document, position }, gnumericGrammar, false, false, {
          reference: ref => serializeReference({ ...ref.first, sheetRelative: false, sheet: ref.first.sheet ?? sheet.name },
            ref.last ? { ...ref.last, sheetRelative: false, sheet: ref.last.sheet ?? ref.first.sheet ?? sheet.name } : undefined, gnumericGrammar, position)
        }) : undefined;
        evaluations.push({ row: evaluations.length, column: 0, ...(statistical
          ? { value: { kind: "boolean", value: statistical(cell) } as const }
          : { value: { kind: "blank" } as const, formula: formula!, formulaDirty: true }) });
        pending.push({ cell, rule, overlay, format, font: dxf?.children.find(node => node.name === "font" && node.namespace === main) });
      }
    }
  }
  if (!pending.length) return book.sheets;
  const calculated = await recalculateWorkbook({ ...book, sheets: [...book.sheets.map(sheet => ({ id: sheet.id, name: sheet.name,
    cells: sheet.cells.map(cell => ({ row: cell.row, column: cell.column, value: cell.cachedResult ?? cell.value })) })),
    { id: helper, name: helper, cells: evaluations }] }, context);
  const overlays = new Map<Cell, Record<string, string | number>>(), stopped = new Set<Cell>();
  const formats = new Map<Cell, string>();
  const fonts = new Map<Cell, Record<string, string | number>>();
  for (const result of calculated.sheets.at(-1)!.cells) {
    tick();
    const { cell, rule, overlay, format, font } = pending[result.row]!;
    if (stopped.has(cell) || result.value.kind !== "boolean" || !result.value.value) continue;
    overlays.set(cell, { ...overlay, ...overlays.get(cell) });
    const properties: Record<string, string | number> = {};
    for (const field of font?.children ?? []) {
      tick(); if (field.namespace !== main) continue;
      const value = field.attributes.val;
      if (field.name === "b" || field.name === "i") properties[field.name === "b" ? "Bold" : "Italic"] = ["0", "false"].includes(value ?? "1") ? 0 : 1;
      else if (field.name === "u") properties.Underline = ["none", "single", "double", "singleAccounting", "doubleAccounting"].indexOf(value ?? "single");
    }
    if (Object.keys(properties).length) fonts.set(cell, { ...properties, ...fonts.get(cell) });
    if (format !== undefined && !formats.has(cell)) formats.set(cell, format);
    if (["1", "true"].includes(rule.attributes.stopIfTrue ?? "")) stopped.add(cell);
  }
  return book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => {
    const overlay = overlays.get(cell), font = fonts.get(cell);
    if (formats.has(cell)) cell = { ...cell, format: formats.get(cell)! };
    if ((!overlay || !Object.keys(overlay).length) && !font) return cell;
    const canonical = cell.style?.gnumeric;
    const children = odfChildren(canonical), originalFont = children.find(node => odfObject(node)?.name === "Font");
    const fontNode = font ? { name: "Font", namespace: "http://www.gnumeric.org/v10.dtd", text: String(odfObject(originalFont)?.text ?? ""), children: [],
      attributes: Object.entries({ ...odfAttributes(originalFont), ...font }).map(([name, value]) => ({ name, namespace: "", value: String(value) })) } : undefined;
    return { ...cell, style: { ...cell.style, gnumeric: { name: "Style", namespace: "http://www.gnumeric.org/v10.dtd", text: "",
      attributes: Object.entries({ ...odfAttributes(canonical), ...overlay }).map(([name, value]) => ({ name, namespace: "", value: String(value) })),
      children: fontNode ? [...children.filter(node => odfObject(node)?.name !== "Font"), fontNode] : children } } };
  }) }));
}
