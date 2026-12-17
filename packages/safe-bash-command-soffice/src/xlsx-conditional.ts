import { xlsxConditionalColor } from "./xlsx-conditional-color.js";
import { xlsxDataBars } from "./xlsx-data-bars.js";
import { xlsxIconSets } from "./xlsx-icon-sets.js";
import type { PdfCellIcon, PdfDataBar } from "safe-bash-command-ssconvert/codecs/pdf";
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

async function thresholdFormula(expression: string, book: Workbook, sheet: Sheet, base: { row: number; column: number },
  context: CapabilityContext, tick: () => void): Promise<number> {
  const parsed = parseExpression(expression.startsWith("=") ? expression : "=" + expression,
    { grammar: excelGrammar, workbook: book, position: { sheet: sheet.id, ...base }, signal: context.signal, onWork: tick, maximumDepth: context.limits.formulaDepth });
  if (!parsed.ok) throw new SsconvertError("unsupported-feature", "Invalid XLSX conditional threshold formula");
  // Append a temporary sheet with the formula explicitly bound to the source sheet.
  let helper = "__Calc_xlsx_scale";
  while (book.sheets.some(sheet => sheet.id === helper || sheet.name === helper)) { tick(); helper += "_"; }
  const position = { sheet: sheet.id, ...base };
  const formula = serializeExpression(parsed.document, gnumericGrammar, false, false, {
    reference: ref => serializeReference({ ...ref.first, sheetRelative: false, sheet: ref.first.sheet ?? sheet.name },
      ref.last ? { ...ref.last, sheetRelative: false, sheet: ref.last.sheet ?? ref.first.sheet ?? sheet.name } : undefined, gnumericGrammar, position)
  });
  const calculated = await recalculateWorkbook({ ...book, sheets: [...book.sheets,
    { id: helper, name: helper, cells: [{ ...base, value: { kind: "blank" }, formula, formulaDirty: true }] }] }, context);
  const result = calculated.sheets.at(-1)!.cells[0]!.value;
  return result.kind === "number" ? result.value : NaN;
}

/** Resolve scale thresholds once for the whole (possibly disjoint) numeric population. */
async function colorScale(rule: MetadataNode, cells: readonly Cell[], theme: MetadataNode | undefined,
  book: Workbook, sheet: Sheet, base: { row: number; column: number }, context: CapabilityContext, tick: () => void
): Promise<(cell: Cell) => Readonly<Record<string, string | number>> | undefined> {
  const unsupported = () => new SsconvertError("unsupported-feature", "Unsupported XLSX color scale");
  const scale = rule.children.find(node => node.name === "colorScale" && node.namespace === rule.namespace);
  const thresholds = scale?.children.filter(node => node.name === "cfvo" && node.namespace === rule.namespace) ?? [];
  const colors = scale?.children.filter(node => node.name === "color" && node.namespace === rule.namespace) ?? [];
  if (![2, 3].includes(thresholds.length) || colors.length !== thresholds.length) throw unsupported();
  const values: number[] = [];
  for (const cell of cells) {
    tick();
    const value = cell.cachedResult ?? cell.value;
    if (value.kind === "number" && Number.isFinite(value.value)) values.push(value.value);
  }
  values.sort((a, b) => { tick(); return a - b; });
  if (!values.length) return () => undefined;
  const stops: { value: number; type: string | undefined; color: number[] }[] = [];
  for (const [index, threshold] of thresholds.entries()) {
    tick();
    const type = threshold.attributes.type;
    let value = Number(threshold.attributes.val);
    if (type === "min") value = values[0]!;
    else if (type === "max") value = values.at(-1)!;
    else if (type === "percent") value = values[0]! + (values.at(-1)! - values[0]!) * value / 100;
    else if (type === "percentile") {
      const rank = Math.max(0, Math.min(1, value / 100)) * (values.length - 1), lower = Math.floor(rank);
      value = values[lower]! + (rank - lower) * ((values[lower + 1] ?? values[lower]!) - values[lower]!);
    } else if (type === "formula") {
      const expression = threshold.attributes.val ?? threshold.children.find(node => node.name === "f" && node.namespace === excel)?.text ?? "";
      value = await thresholdFormula(expression, book, sheet, base, context, tick);
    } else if (type !== "num") throw unsupported();
    const color = xlsxConditionalColor(colors[index], theme);
    if (!Number.isFinite(value) || !color) throw unsupported();
    stops.push({ value, type, color });
  }
  return cell => {
    const value = cell.cachedResult ?? cell.value;
    if (value.kind !== "number" || !Number.isFinite(value.value)) return undefined;
    let index = 1;
    const equal = stops[1]!.type === "percentile" && value.value === stops.at(-1)!.value && value.value === stops[1]!.value;
    while (index < stops.length - 1 && (value.value > stops[index]!.value || equal)) { tick(); index++; }
    const low = stops[index - 1]!, high = stops[index]!;
    const lowValue = equal && index > 1 ? low.value - 1 : low.value;
    const fraction = value.value <= lowValue ? 0 : value.value >= high.value ? 1 : (value.value - lowValue) / (high.value - lowValue);
    return { Shade: 1, Back: low.color.map((channel, i) => ((channel + Math.trunc(fraction * (high.color[i]! - channel))) * 257).toString(16)).join(":") };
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
export async function xlsxConditionalSheets(book: Workbook, context: CapabilityContext): Promise<{ sheets: readonly Sheet[]; dataBars: Map<string, Map<string, PdfDataBar>>; icons: Map<string, Map<string, PdfCellIcon>> }> {
  const tick = printWork(context);
  const icons = new Map<string, Map<string, PdfCellIcon>>();
  const dataBars = new Map<string, Map<string, PdfDataBar>>();
  const metadata = (book.unsupportedRecords ?? []).filter(record => ["theme", "dxfs"].includes(record.kind)).map(record => metadataNode(record.data, tick));
  const theme = metadata.find(node => node?.name === "theme");
  const dxfs = metadata.find(node => node?.name === "dxfs" && node.namespace === main)?.children;
  let helper = "__Calc_xlsx_conditions";
  while (book.sheets.some(sheet => sheet.name === helper || sheet.id === helper)) { tick(); helper += "_"; }
  const evaluations: Cell[] = [];
  const pending: { sheet: string; bar?: PdfDataBar; icon?: PdfCellIcon; cell: Cell; rule: MetadataNode; overlay: Readonly<Record<string, string | number>>; format: string | undefined; font: MetadataNode | undefined }[] = [];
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
    const linkedBars = new Map(rules.filter(({ rule }) => rule.namespace === extension && rule.attributes.type === "dataBar" && rule.attributes.id)
      .map(({ rule }) => [rule.attributes.id!, rule]));
    const linkedIds = new Set<string>();
    for (const { rule } of rules) for (const ext of rule.children.filter(node => node.name === "extLst").flatMap(node => node.children))
      for (const id of ext.children) if (id.name === "id" && id.namespace === extension) linkedIds.add(id.text);
    for (const { rule, ranges } of rules) {
      tick();
      const operator = operators[rule.attributes.operator ?? ""], type = rule.attributes.type;
      if (!ranges.length || !["iconSet", "dataBar", "colorScale", "top10", "aboveAverage", "expression", "containsText"].includes(type ?? "") && (type !== "cellIs" || !operator && !["between", "notBetween"].includes(rule.attributes.operator ?? ""))) continue;
      const cells = sheet.cells.filter(cell => {
        tick();
        return ranges.some(range => {
          tick();
          return cell.row >= range.first.row && cell.row <= range.last.row && cell.column >= range.first.column && cell.column <= range.last.column;
        });
      });
      if (type === "iconSet") {
        for (const [cell, icon] of await xlsxIconSets(rule, cells, tick, expression => thresholdFormula(expression, book, sheet, ranges[0]!.first, context, tick))) {
          evaluations.push({ row: evaluations.length, column: 0, value: { kind: "boolean", value: true } });
          pending.push({ sheet: sheet.id, cell, rule, icon, overlay: {}, format: undefined, font: undefined });
        }
        continue;
      }
      if (type === "colorScale") {
        const fill = await colorScale(rule, cells, theme, book, sheet, ranges[0]!.first, context, tick);
        for (const cell of cells) {
          tick();
          const overlay = fill(cell);
          if (!overlay) continue;
          evaluations.push({ row: evaluations.length, column: 0, value: { kind: "boolean", value: true } });
          pending.push({ sheet: sheet.id, cell, rule, overlay, format: undefined, font: undefined });
        }
        continue;
      }
      if (type === "dataBar") {
        if (rule.namespace === extension && linkedIds.has(rule.attributes.id ?? "")) continue;
        const id = rule.children.filter(node => node.name === "extLst").flatMap(node => node.children).flatMap(node => node.children)
          .find(node => node.name === "id" && node.namespace === extension)?.text;
        for (const [cell, bar] of xlsxDataBars(rule, id ? linkedBars.get(id) : undefined, cells, theme, tick)) {
          evaluations.push({ row: evaluations.length, column: 0, value: { kind: "boolean", value: true } });
          pending.push({ sheet: sheet.id, cell, rule, bar, overlay: {}, format: undefined, font: undefined });
        }
        continue;
      }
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
        pending.push({ sheet: sheet.id, cell, rule, overlay, format, font: dxf?.children.find(node => node.name === "font" && node.namespace === main) });
      }
    }
  }
  if (!pending.length) return { sheets: book.sheets, dataBars, icons };
  const calculated = await recalculateWorkbook({ ...book, sheets: [...book.sheets.map(sheet => ({ id: sheet.id, name: sheet.name,
    cells: sheet.cells.map(cell => ({ row: cell.row, column: cell.column, value: cell.cachedResult ?? cell.value })) })),
    { id: helper, name: helper, cells: evaluations }] }, context);
  const overlays = new Map<Cell, Record<string, string | number>>(), stopped = new Set<Cell>();
  const formats = new Map<Cell, string>();
  const fonts = new Map<Cell, Record<string, string | number>>();
  for (const result of calculated.sheets.at(-1)!.cells) {
    tick();
    const { sheet, bar, icon, cell, rule, overlay, format, font } = pending[result.row]!;
    if (stopped.has(cell) || result.value.kind !== "boolean" || !result.value.value) continue;
    if (icon) {
      let sheetIcons = icons.get(sheet);
      if (!sheetIcons) { sheetIcons = new Map(); icons.set(sheet, sheetIcons); }
      const address = `${cell.row}:${cell.column}`;
      if (!sheetIcons.has(address)) sheetIcons.set(address, icon);
    }
    if (bar) {
      let bars = dataBars.get(sheet);
      if (!bars) { bars = new Map(); dataBars.set(sheet, bars); }
      const address = `${cell.row}:${cell.column}`;
      if (!bars.has(address)) bars.set(address, bar);
    }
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
  return { dataBars, icons, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => {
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
  }) })) };
}
