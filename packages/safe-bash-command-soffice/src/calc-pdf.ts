import { odfRangeAddresses, odfStatisticalExpression } from "@poe-code/spreadsheet-format-ods/odf-statistical";
import { formatA1 } from "@poe-code/spreadsheet-engine";
import { xlsxConditionalSheets } from "./xlsx-conditional.js";
import { xlsxTableSheets } from "./xlsx-table-styles.js";
import { calcCharts } from "./calc-charts.js";
import { calcShapes } from "./calc-shapes.js";
import type { Codec, ImportedValue, CellValue, Sheet, Cell } from "@poe-code/spreadsheet-engine";
import { SsconvertError } from "@poe-code/spreadsheet-engine/contracts";
import { createOdfXml, odfAttributes, odfChildren, odfObject, odfNamespaces } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { parseXml } from "@poe-code/safe-fs/xml";
import { cellPrintStyle } from "@poe-code/spreadsheet-engine/rendering/print/cell-style";
import { richTextSegments } from "@poe-code/spreadsheet-engine/codecs/rich-text-runs";
import { splitPrintLines } from "@poe-code/spreadsheet-engine/rendering/print/text-lines";
import { printWork } from "@poe-code/spreadsheet-engine/rendering/print/pagination";
import { formatText } from "@poe-code/spreadsheet-engine/formatting/number-format";
import { dateSerial } from "@poe-code/spreadsheet-engine/formulas/functions/dates";
import { parseFormatSections, selectFormatSection } from "@poe-code/spreadsheet-engine/formatting/sections";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import { localReferenceRange } from "@poe-code/spreadsheet-engine/formulas/local-references";
import { serializeExpression, serializeReference } from "@poe-code/spreadsheet-engine/formulas/serialization";
import { odfGrammar, gnumericGrammar } from "@poe-code/spreadsheet-engine/formulas/conventions";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/recalculation";
import { writePdf } from "safe-bash-command-ssconvert/codecs/pdf";
import fontkit from "@pdf-lib/fontkit";
import { calcFonts } from "./calc-fonts.js";
import { calcRowHeights } from "./calc-row-heights.js";

function length(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const factor = { cm: 72 / 2.54, mm: 72 / 25.4, in: 72, pt: 1, pc: 12 }[value.slice(-2)];
  const result = Number(value.slice(0, -2)) * (factor ?? NaN);
  return Number.isFinite(result) && result >= 0 ? result : fallback;
}

function matches(condition: string, value: CellValue): boolean {
  if (condition.startsWith('contains-text("') && condition.endsWith('")')) {
    const text = condition.slice(15, -2).replaceAll('""', '"');
    return value.kind === "string" && value.value.toLowerCase().includes(text.toLowerCase());
  }
  const between = ["cell-content-is-between(", "cell-content-is-not-between("].find(prefix => condition.startsWith(prefix));
  if (between && condition.endsWith(")")) {
    if (value.kind !== "number") return false;
    const [low, high] = condition.slice(between.length, -1).split(",").map(Number);
    if (low === undefined || high === undefined || !Number.isFinite(low) || !Number.isFinite(high)) return false;
    const inside = value.value >= low && value.value <= high;
    return between === "cell-content-is-between(" ? inside : !inside;
  }
  throw new SsconvertError("unsupported-feature", `Unsupported Calc conditional formatting rule: ${condition}`);
}

const node = (name: string, attributes: Record<string, string | number> = {}, children: ImportedValue[] = [], text = ""): ImportedValue => ({
  name, namespace: "http://www.gnumeric.org/v10.dtd", text, children,
  attributes: Object.entries(attributes).map(([name, value]) => ({ name, namespace: "", value: String(value) }))
});

function numberSectionStyle(style: Cell["style"], sectionColor: string | undefined): Cell["style"] {
  const colors: Record<string, string> = { black: "0:0:0", blue: "0:0:FFFF", cyan: "0:FFFF:FFFF", green: "0:FFFF:0",
    magenta: "FFFF:0:FFFF", red: "FFFF:0:0", white: "FFFF:FFFF:FFFF", yellow: "FFFF:FFFF:0" };
  const color = colors[sectionColor?.toLowerCase() ?? ""];
  if (!color) return style;
  const canonical = style?.gnumeric;
  return { ...style, gnumeric: node("Style", { ...odfAttributes(canonical), Fore: color }, [...odfChildren(canonical)]) };
}

/** Project Calc presentation, charts and shapes onto the shared spreadsheet PDF painter. */
export const calcPdf: Codec = {
  id: "soffice:calc-pdf", description: "Calc PDF export", extensions: ["pdf"],
  exportOptionRules: {"single-page-sheets": {kind: "boolean"}},
  async write(book, options, context) {
    const singlePageSheets = options.includes("single-page-sheets=true");
    options = options.filter(option => option !== "single-page-sheets=true");
    if (book.unsupportedRecords?.some(record => {
      const visibility = odfObject(record.data)?.visibility;
      return record.kind === "non-worksheet" && record.disposition === "dropped" && visibility !== "hidden" && visibility !== "veryHidden";
    }))
      throw new SsconvertError("unsupported-feature", "Unsupported non-worksheet sheet: PDF export would lose workbook tabs, including chart sheets");
    const { readOdfStyles } = await import("@poe-code/spreadsheet-format-ods/odf");
    const tick = printWork(context), xml = createOdfXml(context, true);
    const printTime = context.clock?.now() ?? Date.now();
    const definitions = (book.unsupportedRecords ?? []).flatMap(record => {
      tick();
      return ["styles", "automatic-styles", "master-styles"].includes(record.kind) ? [odfObject(record.data)?.xml] : [];
    });
    const styles = readOdfStyles([parseXml(xml.document("office:document-styles", definitions.map(value => xml.retained(value)).join("")))], tick);
    const named = new Map<string, ImportedValue>();
    for (const container of definitions) for (const child of odfChildren(container)) {
      tick();
      const name = odfAttributes(child, odfNamespaces.style).name;
      if (name) named.set(odfObject(child)?.name + ":" + name, child);
    }
    // Conditional formulas read the already-calculated values, without copying
    // print styles and the potentially million-entry row/column metadata.
    const calculation = { ...book, sheets: book.sheets.map(sheet => ({ id: sheet.id, name: sheet.name, cells: sheet.cells.map(cell =>
      ({ row: cell.row, column: cell.column, value: cell.cachedResult ?? cell.value })) })) };
    let helper = "__Calc_condition";
    while (book.sheets.some(sheet => sheet.id === helper || sheet.name === helper)) { tick(); helper += "_"; }
    async function condition(properties: Record<string, string>, sheet: Sheet, cell: Cell): Promise<boolean> {
      const expression = properties.condition ?? "";
      const value = cell.cachedResult ?? cell.value;
      let source: string;
      if (expression.startsWith("is-true-formula(") && expression.endsWith(")")) source = expression.slice(16, -1);
      else if (expression.startsWith("formula-is(") && expression.endsWith(")")) source = expression.slice(11, -1);
      else {
        const comparison = (expression.startsWith("cell-content()") ? expression.slice(14) : expression).trim();
        const operator = ["<=", ">=", "!=", "<>", "=", "<", ">"].find(op => comparison.startsWith(op));
        if (!operator) return matches(expression, value);
        if (value.kind !== "number") return false;
        source = String(value.value) + (operator === "!=" ? "<>" : operator) + comparison.slice(operator.length);
      }
      const evaluated = await evaluate(source, properties, sheet, cell);
      return evaluated.kind === "boolean" ? evaluated.value : evaluated.kind === "number" && evaluated.value !== 0;
    }
    async function evaluate(source: string, properties: Record<string, string>, sheet: Sheet, cell: Cell): Promise<CellValue> {
      const position = { sheet: sheet.id, row: cell.row, column: cell.column };
      const base = properties["base-cell-address"] ? parseExpression("=[" + properties["base-cell-address"] + "]", {
        grammar: odfGrammar, position: { sheet: sheet.id, row: 0, column: 0 }, workbook: calculation, signal: context.signal, onWork: tick
      }) : undefined;
      const reference = base?.ok && base.document.root.kind === "reference" ? base.document.root.first : undefined;
      const parsed = parseExpression(source.startsWith("=") ? source : "=" + source, { grammar: odfGrammar, workbook: calculation,
        position: { sheet: sheet.id, row: reference?.row?.value ?? cell.row, column: reference?.column?.value ?? cell.column },
        signal: context.signal, onWork: tick, maximumDepth: context.limits.formulaDepth });
      if (!parsed.ok) throw new Error("Invalid Calc conditional formula");
      const formula = serializeExpression({ ...parsed.document, position }, gnumericGrammar, false, false, {
        reference: ref => serializeReference({ ...ref.first, sheetRelative: false, sheet: ref.first.sheet ?? sheet.name },
          ref.last ? { ...ref.last, sheetRelative: false, sheet: ref.last.sheet ?? ref.first.sheet ?? sheet.name } : undefined, gnumericGrammar, position)
      });
      const result = await recalculateWorkbook({ ...calculation, sheets: [...calculation.sheets,
        { id: helper, name: helper, cells: [{ row: cell.row, column: cell.column, value: { kind: "blank" }, formula, formulaDirty: true }] }] }, context);
      return result.sheets.at(-1)!.cells[0]!.value;
    }
    let printerPaper: string | undefined;
    const settings = (book.unsupportedRecords ?? []).filter(record => record.kind === "document-settings").map(record => odfObject(record.data)?.xml);
    while (settings.length) {
      tick();
      const setting = settings.pop(), attributes = odfAttributes(setting, odfNamespaces.config);
      if (odfObject(setting)?.name !== "config-item" || attributes.name !== "PrinterSetup" || attributes.type !== "base64Binary") {
        settings.push(...odfChildren(setting));
        continue;
      }
      const encoded = String(odfObject(setting)?.text ?? "");
      tick(encoded.length);
      let data: string;
      try { data = atob(encoded); } catch { continue; }
      // LibreOffice's CUPS JobData ends with NUL-separated PPD key:value pairs.
      // Older files spell the section marker PPDContexData (without the second t).
      const marker = ["\nPPDContextData\n", "\nPPDContexData\n"].find(marker => data.includes(marker));
      if (!marker) continue;
      const start = data.indexOf(marker) + marker.length, end = data.indexOf("\0\0", start);
      if (end < 0) continue;
      for (const entry of data.slice(start, end).split("\0")) {
        tick();
        const colon = entry.indexOf(":");
        if (entry.slice(0, colon) === "PageSize") printerPaper = entry.slice(colon + 1);
      }
    }
    // Calc resolves Excel's system date formats at the PDF boundary. Use the
    // source format ID so explicit custom two-digit years remain unchanged.
    // Apply this before conditional formats, which may override the display.
    const datedSheets = book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => {
      tick();
      const id = odfAttributes(cell.style?.xlsx).numFmtId;
      const format = id === "14" ? "m/d/yyyy" : id === "22" ? "m/d/yyyy h:mm" : undefined;
      return format ? { ...cell, format } : cell;
    }) }));
    const sheets: Sheet[] = [];
    const conditional = await xlsxConditionalSheets({ ...book, sheets: xlsxTableSheets({ ...book, sheets: datedSheets }, context) }, context);
    let materialized = conditional.sheets.reduce((total, sheet) => total + sheet.cells.length, 0);
    for (let sheet of conditional.sheets) {
      if (!singlePageSheets && sheet.visibility && sheet.visibility !== "visible") continue;
      if (sheet.view?.xlsxDefaultStyle) {
        const defaultStyle = odfObject(sheet.view.xlsxDefaultStyle);
        const style = cellPrintStyle({ gnumeric: node("Style", {}, odfChildren(defaultStyle?.gnumeric)
          .filter(child => odfObject(child)?.name === "Font")) }, tick);
        const bytes = await calcFonts.resolve({ family: style.family, bold: style.bold, italic: style.italic,
          maxBytes: context.limits.inputBytes, signal: context.signal });
        if (!bytes) throw new Error("Calc default font unavailable");
        tick(bytes.length);
        const font = fontkit.create(bytes);
        // Calc converts character widths with the default font's widest digit,
        // rounded to twips, rather than Gnumeric's fixed seven-pixel digit.
        let digitWidth = 0;
        for (const digit of "0123456789") {
          tick();
          digitWidth = Math.max(digitWidth, Math.round(font.glyphForCodePoint(digit.codePointAt(0)!).advanceWidth * style.size / font.unitsPerEm * 20) / 20);
        }
        const format = odfAttributes(sheet.view.xlsxFormat);
        const defaultWidth = Number(format.defaultColWidth), baseWidth = Number(format.baseColWidth);
        const defaultColumnWidth = defaultWidth > 0 ? defaultWidth * digitWidth
          : baseWidth > 0 ? baseWidth * digitWidth + 5 * 72 / 96 : 8.5 * digitWidth;
        sheet = { ...sheet, view: { ...sheet.view, defaultColumnWidth: Math.round(defaultColumnWidth * 20) / 20 },
          columns: (sheet.columns ?? []).map(column => {
            tick();
            const width = column.style?.xlsxWidth;
            return typeof width === "number" ? { ...column, sizePoints: Math.round(width * digitWidth * 20) / 20 } : column;
          }) };
      }
      if (sheet.unsupportedRecords?.some(record => record.kind === "chart-sheet")) {
        // A chart tab is one full-page drawing, with no worksheet cell grid.
        sheet = { ...sheet, unsupportedRecords: [...sheet.unsupportedRecords.filter(record => record.kind !== "PrintInformation"),
          { source: "Gnumeric_XmlIO:sax", kind: "PrintInformation", disposition: "retained", data: node("PrintInformation", {}, [
            node("paper", { width: 595.28, height: 841.89 }), node("orientation", {}, [], "landscape"),
            node("Scale", { type: "fit", cols: 1, rows: 1 }), node("Margins", {}, ["top", "bottom", "left", "right"].map(name => node(name, { Points: 36 })))
          ]) }] };
      }
      if (!sheet.view?.odf && !sheet.unsupportedRecords?.some(record => {
        tick(); return record.source === "Gnumeric_OpenCalc:openoffice" && record.kind === "table";
      })) {
        // Calc's default page style uses 1077/1417 twips horizontally/vertically.
        // Seed it before imported print settings so explicit margins (including
        // chart-sheet margins) keep precedence over these PDF-only defaults.
        sheet = { ...sheet, unsupportedRecords: [
          { source: "Gnumeric_XmlIO:sax", kind: "PrintInformation", disposition: "retained", data: node("PrintInformation", {}, [
            node("Margins", {}, Object.entries({ left: 1077 / 20, right: 1077 / 20, top: 1417 / 20, bottom: 1417 / 20,
              header: 737 / 20, footer: 737 / 20 }).map(([name, Points]) => node(name, { Points })))
          ]) }, ...(sheet.unsupportedRecords ?? [])
        ], cells: sheet.cells.map(cell => {
          tick();
          const value = cell.cachedResult ?? cell.value;
          const format = cell.format ?? (value.kind === "number" ? value.format : undefined);
          if (value.kind !== "number" || !format) return cell;
          const section = selectFormatSection(parseFormatSections(format, { book, context, tick }), value.value).section;
          const style = numberSectionStyle(cell.style, section.color);
          return !style || style === cell.style ? cell : { ...cell, style };
        }) };
        sheets.push({ ...sheet, unsupportedRecords: [...(sheet.unsupportedRecords ?? []), ...(await calcCharts(book, sheet, context)), ...(await calcShapes(book, sheet, context))] });
        continue;
      }
      const conditionalRanges = (sheet.unsupportedRecords ?? []).flatMap(record => {
        tick();
        const container = odfObject(record.data)?.xml;
        if (record.kind !== "conditional-formats" || odfObject(container)?.namespace !== odfNamespaces.calcext) return [];
        return odfChildren(container).flatMap(group => {
          tick();
          const address = odfAttributes(group, odfNamespaces.calcext)["target-range-address"];
          if (!address) return [];
          const addresses = odfRangeAddresses(address, tick);
          const ranges = addresses.map(address => {
            const parsed = parseExpression("=[" + address + "]", { grammar: odfGrammar,
              position: { sheet: sheet.id, row: 0, column: 0 }, workbook: calculation, signal: context.signal, onWork: tick });
            if (!parsed.ok || parsed.document.root.kind !== "reference") throw new SsconvertError("unsupported-feature", "Unsupported Calc conditional formatting range");
            const first = parsed.document.root.first, last = parsed.document.root.last ?? first;
            if (first.workbook || last.workbook || (first.sheet ?? sheet.name) !== sheet.name || (last.sheet ?? first.sheet ?? sheet.name) !== sheet.name
              || !first.row || !first.column || !last.row || !last.column) throw new SsconvertError("unsupported-feature", "Unsupported Calc conditional formatting range");
            return { first, last };
          });
          if (!ranges.length) throw new SsconvertError("unsupported-feature", "Unsupported Calc conditional formatting range");
          const population = ranges.map(({ first, last }) => `[.$${formatA1(0, first.column!.value).slice(0, -1)}$${first.row!.value + 1}:.$${formatA1(0, last.column!.value).slice(0, -1)}$${last.row!.value + 1}]`);
          return ranges.map(({ first, last }) => ({ firstRow: Math.min(first.row!.value, last.row!.value), lastRow: Math.max(first.row!.value, last.row!.value), firstColumn: Math.min(first.column!.value, last.column!.value), lastColumn: Math.max(first.column!.value, last.column!.value),
            population,
            scales: odfChildren(group).filter(child => odfObject(child)?.name === "color-scale" && odfObject(child)?.namespace === odfNamespaces.calcext),
            stops: [] as { value: number; color: number[]; type: string }[][],
            conditions: odfChildren(group).filter(child => odfObject(child)?.name === "condition" && odfObject(child)?.namespace === odfNamespaces.calcext)
              .map((child): Record<string, string> => { const attributes = odfAttributes(child, odfNamespaces.calcext); return { ...attributes, condition: attributes.value ?? "" }; }) }));
        });
      });
      for (const range of conditionalRanges) {
        if (!range.scales.length) continue;
        // Visit stored cells, never expand a scale's potentially whole-sheet range.
        const values: number[] = [];
        for (const cell of sheet.cells) {
          tick();
          const value = cell.cachedResult ?? cell.value;
          if (cell.row >= range.firstRow && cell.row <= range.lastRow && cell.column >= range.firstColumn && cell.column <= range.lastColumn
            && value.kind === "number" && Number.isFinite(value.value)) values.push(value.value);
        }
        if (!values.length) continue;
        values.sort((a, b) => { tick(); return a - b; });
        for (const scale of range.scales) {
          const entries = [];
          for (const entry of odfChildren(scale)) {
            tick();
            if (odfObject(entry)?.name !== "color-scale-entry" || odfObject(entry)?.namespace !== odfNamespaces.calcext) continue;
            const attributes = odfAttributes(entry, odfNamespaces.calcext);
            let value = Number(attributes.value);
            if (attributes.type === "formula") {
              const result = await evaluate(attributes.value ?? "", {}, sheet,
                { row: range.firstRow, column: range.firstColumn, value: { kind: "blank" } });
              value = result.kind === "number" ? result.value : NaN;
            }
            const color = attributes.color ?? "";
            if (color.length !== 7 || color[0] !== "#" || ![...color.slice(1)].every(char => "0123456789abcdef".includes(char.toLowerCase()))) continue;
            entries.push({ type: attributes.type ?? "", value, color: [1, 3, 5].map(index => Number.parseInt(color.slice(index, index + 2), 16)) });
          }
          if (entries.length < 2) continue;
          const first = entries[0]!, last = entries.at(-1)!;
          const min = ["number", "formula"].includes(first.type) ? first.value : values[0]!;
          const max = ["number", "formula"].includes(last.type) ? last.value : values.at(-1)!;
          if (min > max) continue;
          const stops = entries.map(entry => {
            tick();
            let value = entry.value;
            if (entry.type === "minimum") value = min;
            else if (entry.type === "maximum") value = max;
            else if (entry.type === "percent") value = min + (max - min) * value / 100;
            else if (entry.type === "percentile") {
              const rank = Math.max(0, Math.min(1, value / 100)) * (values.length - 1), index = Math.floor(rank);
              value = values[index]! + (rank - index) * ((values[index + 1] ?? values[index]!) - values[index]!);
            } else if (!["number", "formula"].includes(entry.type)) value = NaN;
            return { ...entry, value };
          });
          if (stops.every(stop => Number.isFinite(stop.value))) range.stops.push(stops);
        }
      }
      // Blank styles are retained as rectangular runs, including row/column
      // defaults. Evaluate only their intersection with the selected print extent;
      // a whole-column default must never allocate a million blank cells.
      let lastRow = 0, lastColumn = 0;
      const candidates = new Map<string, Cell>();
      for (const cell of sheet.cells) {
        tick();
        candidates.set(`${cell.row}:${cell.column}`, cell);
        if (cell.value.kind !== "blank" || cell.formula) {
          lastRow = Math.max(lastRow, cell.row);
          lastColumn = Math.max(lastColumn, cell.column);
        }
      }
      for (const merge of sheet.merges ?? []) {
        tick();
        if (candidates.has(`${merge.startRow}:${merge.startColumn}`)) {
          lastRow = Math.max(lastRow, merge.endRow);
          lastColumn = Math.max(lastColumn, merge.endColumn);
        }
      }
      const printAreas: { firstRow: number; lastRow: number; firstColumn: number; lastColumn: number }[] = [];
      for (const name of singlePageSheets ? [] : book.names ?? []) {
        tick();
        if (name.name !== "Print_Area" || name.sheet !== undefined && name.sheet !== sheet.id) continue;
        const position = name.position ?? { sheet: sheet.id, row: 0, column: 0 };
        const parsed = parseExpression(name.expression, { grammar: gnumericGrammar, position, workbook: book,
          signal: context.signal, onWork: tick, maximumDepth: context.limits.formulaDepth });
        if (!parsed.ok) continue;
        const pending = [parsed.document.root];
        while (pending.length) {
          tick();
          const part = pending.pop()!;
          if (part.kind === "parentheses") pending.push(part.child);
          else if (part.kind === "binary" && part.op === "union") pending.push(part.right, part.left);
          else if (part.kind === "reference") {
            const range = localReferenceRange(book, part, position);
            if (range?.sheets.some(target => target.id === sheet.id)) printAreas.push(range);
          }
        }
      }
      if (!printAreas.length) printAreas.push({ firstRow: 0, lastRow, firstColumn: 0, lastColumn });
      const regions = (sheet.unsupportedRecords ?? []).flatMap(record => {
        tick();
        if (record.source !== "Gnumeric_OpenCalc:openoffice" || record.kind !== "table-cell" || record.disposition !== "retained") return [];
        const data = odfObject(record.data), style = odfObject(data?.style);
        if (!style || typeof data?.row !== "number" || typeof data.column !== "number" || typeof data.rows !== "number" || typeof data.columns !== "number") return [];
        return [{ firstRow: data.row, lastRow: data.row + data.rows - 1,
          firstColumn: data.column, lastColumn: data.column + data.columns - 1, style }];
      });
      for (const range of [...regions.filter(region => odfChildren(region.style.odf).some(child => { tick(); return odfObject(child)?.name === "map"; })), ...conditionalRanges.filter(range => range.conditions.length)]) for (const area of printAreas) {
        tick();
        for (let row = Math.max(range.firstRow, area.firstRow); row <= Math.min(area.lastRow, range.lastRow); row++)
          for (let column = Math.max(range.firstColumn, area.firstColumn); column <= Math.min(area.lastColumn, range.lastColumn); column++) {
            tick();
            const key = `${row}:${column}`;
            if (candidates.has(key)) continue;
            if (++materialized > context.limits.cells) throw new SsconvertError("resource-limit", "Calc conditional cell limit exceeded");
            let style: Cell["style"];
            for (const region of regions) {
              tick();
              if (row >= region.firstRow && row <= region.lastRow && column >= region.firstColumn && column <= region.lastColumn) style = region.style;
            }
            candidates.set(key, { row, column, value: { kind: "blank" }, ...(style ? { style } : {}) });
          }
      }
      const cells: Cell[] = [];
      for (const cell of candidates.values()) {
        tick();
        // The imported cell already includes text links and resolved default/parent styles.
        let display = cell.style?.odf ? { style: cell.style, ...(cell.format ? { format: cell.format } : {}) } : undefined;
        for (const map of odfChildren(cell.style?.odf)) {
          const properties = odfAttributes(map, odfNamespaces.style);
          if (odfObject(map)?.name === "map" && await condition(properties, sheet, cell)) {
            display = styles.resolve(properties["apply-style-name"]) ?? display;
            break;
          }
        }
        let background: string | undefined;
        for (const range of conditionalRanges) {
          tick();
          if (cell.row < range.firstRow || cell.row > range.lastRow || cell.column < range.firstColumn || cell.column > range.lastColumn) continue;
          const value = cell.cachedResult ?? cell.value;
          if (value.kind === "number") for (const stops of range.stops) {
            let index = 1;
            const equal = stops[1]!.type === "percentile" && value.value === stops.at(-1)!.value && value.value === stops[1]!.value;
            while (index < stops.length - 1 && (value.value > stops[index]!.value || equal)) { tick(); index++; }
            const low = stops[index - 1]!, high = stops[index]!;
            const lowValue = equal && index > 1 ? low.value - 1 : low.value;
            const fraction = value.value <= lowValue ? 0 : value.value >= high.value ? 1 : (value.value - lowValue) / (high.value - lowValue);
            // Calc truncates the channel delta before adding the starting color.
            background = low.color.map((channel, i) => ((channel + Math.trunc(fraction * (high.color[i]! - channel))) * 257).toString(16)).join(":");
            break;
          }
          for (const properties of range.conditions) {
            const statistical = odfStatisticalExpression(properties.condition ?? "", range.population, `[.${formatA1(cell.row, cell.column)}]`);
            const active = statistical ? { ...properties, condition: `is-true-formula(${statistical})`, "base-cell-address": "" } : properties;
            if (await condition(active, sheet, cell)) {
              const applied = styles.resolve(properties["apply-style-name"]);
              if (!applied) throw new SsconvertError("unsupported-feature", "Unsupported Calc conditional formatting style");
              display = applied;
              break;
            }
          }
        }
        if (background) {
          const style = display?.style ?? cell.style ?? {};
          display = { ...display, style: { ...style, gnumeric: node("Style",
            { ...odfAttributes(style.gnumeric), Shade: 1, Back: background }, [...odfChildren(style.gnumeric)]) } };
        }
        if (!display) { cells.push(cell); continue; }
        const format = display.format ?? cell.format;
        const value = cell.cachedResult ?? cell.value;
        let style = display.style;
        if (value.kind === "number" && format) {
          const host = { book, context, tick };
          const section = selectFormatSection(parseFormatSections(format, host), value.value).section;
          style = numberSectionStyle(style, section.color)!;
        }
        cells.push({ ...cell, value, ...(format ? { format } : {}), style });
      }
      // Conditions have been evaluated above. Their canonical export metadata
      // is not static paint (including when looking up a blank neighbour).
      // Keep other retained styles, and leave the source workbook untouched.
      sheet = { ...sheet, unsupportedRecords: (sheet.unsupportedRecords ?? []).map(record => {
        tick();
        if (record.source !== "Gnumeric_XmlIO:sax" || record.kind !== "Styles" || record.disposition !== "retained") return record;
        return { ...record, data: node("Styles", odfAttributes(record.data), odfChildren(record.data).flatMap(region => {
          tick();
          const children = odfChildren(region).flatMap(style => {
            tick();
            const retained = odfChildren(style).filter(child => {
              tick(); return odfObject(child)?.name !== "Condition" || odfObject(child)?.namespace !== "http://www.gnumeric.org/v10.dtd";
            });
            if (retained.length === odfChildren(style).length) return [style];
            const attributes = odfAttributes(style);
            return retained.length || Object.keys(attributes).length ? [node("Style", attributes, retained)] : [];
          });
          return children.length ? [node("StyleRegion", odfAttributes(region), children)] : [];
        })) };
      }) };
      const master = named.get("master-page:" + odfAttributes(sheet.view?.odf, odfNamespaces.style)["master-page-name"]);
      const layout = named.get("page-layout:" + odfAttributes(master, odfNamespaces.style)["page-layout-name"]);
      const properties = odfChildren(layout).find(child => odfObject(child)?.name === "page-layout-properties");
      const fo = odfAttributes(properties, odfNamespaces.fo);
      const margin = (side: string) => length(fo["margin-" + side] ?? fo.margin, 72 * 2 / 2.54);
      const headerFooter = async (kind: "header" | "footer") => {
        const content = odfChildren(master).find(child => odfObject(child)?.name === kind);
        const style = odfChildren(layout).find(child => odfObject(child)?.name === kind + "-style");
        const settings = odfChildren(style).find(child => odfObject(child)?.name === "header-footer-properties");
        const attributes = odfAttributes(settings, odfNamespaces.fo);
        const enabled = content && odfAttributes(content, odfNamespaces.style).display !== "false";
        let pendingSpace = false, lineStart = true;
        function literal(value: string, explicit = false): string {
          tick(value.length);
          if (explicit) {
            const result = (pendingSpace ? " " : "") + value;
            pendingSpace = false;
            if (value) lineStart = false;
            return result;
          }
          let result = "";
          for (const character of value) {
            if (character === " " || character === "\t" || character === "\r" || character === "\n") pendingSpace = !lineStart;
            else {
              result += (pendingSpace ? " " : "") + character;
              pendingSpace = false; lineStart = false;
            }
          }
          return result;
        }
        function text(value: ImportedValue | undefined): string {
          tick();
          const element = odfObject(value);
          if (!element) return "";
          if (element.name === "sheet-name") return literal("&[TAB]", true);
          if (element.name === "page-number") return literal("&[PAGE]", true);
          if (element.name === "page-count") return literal("&[PAGES]", true);
          if ((element.name === "date" || element.name === "time") && !["true", "1"].includes(odfAttributes(value, odfNamespaces.text).fixed ?? "")) {
            const parts = new Intl.DateTimeFormat("en-US", { timeZone: context.environment.timezone, year: "numeric", month: "numeric", day: "numeric",
              hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" }).formatToParts(printTime);
            const part = (kind: string) => Number(parts.find(part => part.type === kind)?.value);
            const date = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
            const pattern = styles.resolveFormat(odfAttributes(value, odfNamespaces.style)["data-style-name"] ?? "")
              ?? (element.name === "date" ? "mm/dd/yyyy" : "hh:mm:ss");
            const formatted = formatText({ kind: "number", value: dateSerial(date, { book }) }, pattern, { book, context, tick });
            return formatted.kind === "string" ? literal(formatted.value, true) : "";
          }
          if (element.name === "s") {
            const count = Number(odfAttributes(value, odfNamespaces.text).c ?? "1");
            if (!Number.isSafeInteger(count) || count < 0) throw new SsconvertError("io", "E Invalid OpenDocument: invalid text space count");
            tick(count);
            return literal(" ".repeat(count), true);
          }
          if (element.name === "line-break") {
            pendingSpace = false; lineStart = true;
            return "\n";
          }
          if (Array.isArray(element.content)) return element.content.map(part => {
            const item = odfObject(part);
            return item?.kind === "text" ? literal(String(item.text ?? "")) : text(odfChildren(value)[Number(item?.index)]);
          }).join("");
          return literal(String(element.text ?? "")) + odfChildren(value).map(text).join("");
        }
        function paragraphs(value: ImportedValue | undefined): string {
          // Only paragraphs contain printable text; container whitespace is XML formatting.
          return odfChildren(value).filter(child => {
            tick();
            const element = odfObject(child);
            return element?.namespace === odfNamespaces.text && element?.name === "p";
          }).map(paragraph => {
            pendingSpace = false; lineStart = true;
            return text(paragraph);
          }).join("\n");
        }
        const regions = { Left: "", Middle: "", Right: "" };
        if (enabled) {
          const children = odfChildren(content);
          for (const [key, region] of [["Left", "region-left"], ["Middle", "region-center"], ["Right", "region-right"]] as const)
            regions[key] = paragraphs(children.find(child => odfObject(child)?.name === region));
          if (!children.some(child => String(odfObject(child)?.name).startsWith("region-"))) regions.Middle = paragraphs(content);
        }
        const runs: ImportedValue[] = [];
        if (enabled) {
          const imported = (sheet.unsupportedRecords ?? []).filter(record => record.kind === "PrintInformation")
            .flatMap(record => odfChildren(record.data)).find(value => odfObject(value)?.name === (kind === "header" ? "Header" : "Footer"));
          for (const key of ["Left", "Middle", "Right"] as const) {
            const section = odfChildren(imported).filter(run => odfObject(run)?.name === "Run" && odfAttributes(run).Section === key);
            if (section.map(run => odfAttributes(run).Field ? `&[${odfAttributes(run).Field}]` : String(odfObject(run)?.text ?? "")).join("") === regions[key])
              runs.push(...section);
          }
        }
        if (!enabled) return { regions, runs, height: 0 };
        const minimum = length(attributes["min-height"], 21.3);
        const fixedHeight = odfAttributes(settings, odfNamespaces.svg).height;
        let height = length(fixedHeight, 0);
        if (fixedHeight === undefined) {
          // Match the shared painter's unstyled 10pt Sans lines, including
          // empty paragraphs and explicit breaks; regions share vertical space.
          const bytes = await calcFonts.resolve({ family: "Sans", bold: false, italic: false,
            maxBytes: context.limits.inputBytes, signal: context.signal });
          if (!bytes) throw new Error("Calc header font unavailable");
          tick(bytes.length);
          const font = fontkit.create(bytes);
          const lineHeight = 10 * (font.ascent - font.descent) / font.unitsPerEm;
          for (const [key, value] of Object.entries(regions)) {
            if (!value) continue;
            const section = runs.filter(run => odfAttributes(run).Section === key);
            if (!section.length) { height = Math.max(height, splitPrintLines(value, tick).length * lineHeight); continue; }
            let total = 0, current = 10;
            for (const run of section) {
              const size = Number(odfAttributes(run).Size ?? 10);
              for (const [index] of splitPrintLines(String(odfObject(run)?.text ?? ""), tick).entries()) {
                if (index) { total += current; current = 10; }
                current = Math.max(current, size);
              }
            }
            height = Math.max(height, total + current);
          }
        }
        let gap = length(attributes[kind === "header" ? "margin-bottom" : "margin-top"], 0);
        if (["true", "1"].includes(odfAttributes(settings, odfNamespaces.style)["dynamic-spacing"] ?? "")) {
          if (fixedHeight === undefined) height = Math.max(minimum, height);
          gap = Math.max(0, gap - Math.max(0, height - minimum));
          return { regions, runs, height: height + gap };
        }
        // ODF minimum height includes the gap; only taller content expands it.
        return { regions, runs, height: fixedHeight === undefined ? Math.max(minimum, height + gap) : height + gap };
      };
      const header = await headerFooter("header"), footer = await headerFooter("footer");
      const margins = { left: margin("left"), right: margin("right"), top: margin("top") + header.height,
        bottom: margin("bottom") + footer.height, header: margin("top"), footer: margin("bottom") };
      const pageProperties = odfAttributes(properties, odfNamespaces.style);
      const firstPageNumber = pageProperties["first-page-number"];
      const width = length(fo["page-width"], 595.2755905511812), height = length(fo["page-height"], 841.8897637795276);
      // ODF dimensions are already oriented; the shared paginator applies orientation.
      const landscape = pageProperties["print-orientation"] === "landscape";
      const print = node("PrintInformation", {}, [node("Margins", {}, Object.entries(margins).map(([name, Points]) => node(name, { Points }))),
        node("Header", header.regions, header.runs), node("Footer", footer.regions, footer.runs),
        ...(firstPageNumber !== undefined && firstPageNumber !== "continue"
          ? [node("first_page_number", { value: firstPageNumber }), node("use_first_page_number", { value: 1 })] : []),
        printerPaper && !fo["page-width"] && !fo["page-height"] ? node("paper", {}, [], printerPaper)
          : node("paper", { width: landscape ? height : width, height: landscape ? width : height })]);
      sheets.push({ ...sheet, cells, unsupportedRecords: [...(sheet.unsupportedRecords ?? []),
        { source: "Gnumeric_XmlIO:sax", kind: "PrintInformation", disposition: "retained" as const, data: print }, ...(await calcCharts(book, sheet, context)), ...(await calcShapes(book, sheet, context))] });
    }
    const firstVisible = sheets.find(sheet => !sheet.visibility || sheet.visibility === "visible");
    const printableSheets = sheets.filter(sheet => {
      if (singlePageSheets) return true;
      tick();
      if (sheet.visibility && sheet.visibility !== "visible") return false;
      // ODS paint and ranges affect rendering, but only cell content or drawings
      // select a sheet. The first-visible fallback below retains its own paint.
      if (sheet.view?.odf) return sheet.cells.some(cell => {
        tick(); return cell.value.kind !== "blank" || !!cell.formula;
      }) || sheet.unsupportedRecords?.some(record => {
        tick(); return ["drawing", "wsDr", "Objects"].includes(record.kind);
      });
      // Calc skips unused tabs, but blank cells can still carry printable ink.
      // Keep drawings and print ranges even when the sheet has no cell values.
      const paintedStyle = (style: Cell["style"]) => {
        const canonical = style?.gnumeric;
        if (!canonical) return false;
        const attributes = Object.fromEntries(Object.entries(odfAttributes(canonical)).filter(([name]) => ["Shade", "Back", "PatternColor"].includes(name)));
        const borders = odfChildren(canonical).filter(child => odfObject(child)?.name === "StyleBorder");
        const printed = cellPrintStyle({ gnumeric: node("Style", attributes, borders) }, tick);
        return !!printed.background || !!printed.borders?.length;
      };
      const content = sheet.cells.some(cell => {
        tick();
        return cell.value.kind !== "blank" || !!cell.formula || paintedStyle(cell.style);
      }) || sheet.rows?.some(axis => { tick(); return paintedStyle(axis.style); })
        || sheet.columns?.some(axis => { tick(); return paintedStyle(axis.style); })
        || odfChildren(sheet.view?.xlsxInheritedStyles).some(region => {
          tick(); return odfChildren(region).some(style => { tick(); return paintedStyle({ gnumeric: style }); });
        })
        || sheet.unsupportedRecords?.some(record => {
          tick();
          // Conditional-format definitions alone do not put ink on the page.
          if (record.kind === "Styles") return odfChildren(record.data).some(region => {
            tick(); return odfChildren(region).some(style => { tick(); return paintedStyle({ gnumeric: style }); });
          });
          return ["drawing", "wsDr", "Objects"].includes(record.kind);
        })
        || book.names?.some(name => {
          tick();
          if (name.name !== "Print_Area" || name.sheet !== undefined && name.sheet !== sheet.id) return false;
          const position = name.position ?? { sheet: sheet.id, row: 0, column: 0 };
          const parsed = parseExpression(name.expression, { grammar: gnumericGrammar, position, workbook: book,
            signal: context.signal, onWork: tick, maximumDepth: context.limits.formulaDepth });
          if (!parsed.ok) return false;
          // XLS supplies #REF! placeholders for unused tabs. Only actual local
          // ranges (including unions) make an otherwise empty tab printable.
          const pending = [parsed.document.root];
          while (pending.length) {
            tick();
            const part = pending.pop()!;
            if (part.kind === "parentheses") pending.push(part.child);
            else if (part.kind === "binary" && part.op === "union") pending.push(part.left, part.right);
            else if (part.kind === "reference" && localReferenceRange(book, part, position)?.sheets.some(target => target.id === sheet.id)) return true;
          }
          return false;
        });
      return content;
    });
    // Keep the prepared page style and header/footer on the empty-workbook page.
    if (!printableSheets.some(sheet => !sheet.visibility || sheet.visibility === "visible") && firstVisible)
      printableSheets.push(firstVisible);
    const { needsUnicodeFont } = await import("./calc-fonts.js");
    const paintedSheets = printableSheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => {
      // Calc's Text number format changes default alignment, not the numeric value.
      if (cell.value.kind === "number" && cell.format === "@" && [undefined, "GNM_HALIGN_GENERAL"].includes(odfAttributes(cell.style?.gnumeric).HAlign)) {
        const canonical = cell.style?.gnumeric;
        cell = { ...cell, style: { ...cell.style, gnumeric: node("Style",
          { ...odfAttributes(canonical), HAlign: "GNM_HALIGN_LEFT" }, [...odfChildren(canonical)]) } };
      }
      // Calc imports unwrapped BIFF and explicit XLSX cell styles through a single-line
      // edit engine. An omitted XLSX cell style retains hard breaks (even with style 0
      // inherited). Normalize only the PDF copy, before measurement and painting.
      if (!cell.formula && (cell.style?.xlsxCellStyle !== undefined || cell.style?.biff !== undefined) && cell.value.kind === "string" &&
        odfAttributes(cell.style.gnumeric).WrapText !== "1" && (cell.value.value.includes("\n") || cell.value.value.includes("\r"))) {
        let value = "", offset = 0;
        const richText: NonNullable<Cell["richText"]>[number][] = [];
        for (const segment of richTextSegments(cell.value.value, cell.richText ?? [], tick)) {
          const text = segment.text.split("\r").join("").split("\n").join("");
          const end = offset + new TextEncoder().encode(text).length;
          if (end > offset && Object.keys(segment.attributes).length) richText.push({ start: offset, end, attributes: segment.attributes });
          value += text;
          offset = end;
        }
        cell = { ...cell, value: { kind: "string", value }, ...(cell.richText ? { richText } : {}) };
      }
      if (cell.value.kind !== "string" || !needsUnicodeFont(cell.value.value)) return cell;
      const canonical = cell.style?.gnumeric, font = odfChildren(canonical).find(child => odfObject(child)?.name === "Font");
      return { ...cell, style: { ...cell.style, gnumeric: node("Style", odfAttributes(canonical), [
        ...odfChildren(canonical).filter(child => child !== font), node("Font", odfAttributes(font), [], "DejaVu Sans")
      ]) } };
    }) }));
    const laidOutSheets: Sheet[] = [];
    for (const sheet of paintedSheets) laidOutSheets.push(await calcRowHeights(sheet, context));
    return writePdf({ ...book, sheets: laidOutSheets }, options, context, { singlePageSheets, skipEmptyPages: !singlePageSheets, dataBars: conditional.dataBars, icons: conditional.icons, shrinkToFit: true, alignVerticalOverflow: true, unicodeMinus: false, ignoreTrailingSpaces: true, fractionalGlyphs: true, cellPadding: 2, threeSpaceIndent: true });
  }
};
