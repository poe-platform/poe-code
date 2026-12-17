import { retainXlsxPhotos } from "./xlsx-photos.js";
import { refreshXlsxPivotValues } from "./xlsx-pivot-values.js";
import { yieldTurn } from "safe-bash-contracts/yield";
import { odsHtml } from "./ods-html.js";
import { calcOdsFormat } from "./ods-formulas.js";
import { calcPdf } from "./calc-pdf.js";
import { singlePageSheets } from "./pdf-single-page-sheets.js";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import type { FormulaNode, FormulaParseOptions } from "@poe-code/spreadsheet-engine/formulas/ast";
import type { EngineConfig, Cell, RangeSource, CapabilityContext } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/recalculation";
import { createFormattingCapability, type FormattingCapability } from "@poe-code/spreadsheet-engine/formatting";
import { fixedNumber } from "@poe-code/spreadsheet-engine/formatting/number-format";
import { xlsxDisplayText, calcTextGeneralNumber, calcDateDisplay } from "./xlsx-dates.js";
import { singleByteTables } from "@poe-code/spreadsheet-engine/encoding/tables";
import { createEngine, type WorkingFiles } from "safe-bash-command-ssconvert/core";
import { SsconvertError, resolveName, type Diagnostic, type Input, type Destination } from "@poe-code/spreadsheet-engine";
import { csvFormat } from "@poe-code/spreadsheet-format-csv";
import { calcXlsFormat } from "./xls-widths.js";
import { xlsFormat } from "@poe-code/spreadsheet-format-xls";
import { xlsxFormat } from "@poe-code/spreadsheet-format-xlsx";

/** Arithmetic is independent of Calc's function dialect and date epoch. */
function compatibleArithmetic(node: FormulaNode): boolean {
  switch (node.kind) {
    case "literal": return node.value.kind === "number" || node.value.kind === "error";
    case "reference": return !node.first.workbook && !node.last?.workbook;
    case "unary": case "parentheses": return compatibleArithmetic(node.child);
    case "binary": return ["+", "-", "*", "/", "^"].includes(node.op)
      && compatibleArithmetic(node.left) && compatibleArithmetic(node.right);
    default: return false;
  }
}

/** ROW and its dynamic reference text have no Calc-specific date semantics. */
function compatibleRowArgument(node: FormulaNode): boolean {
  if (compatibleArithmetic(node)) return true;
  if (node.kind === "literal") return node.value.kind === "string" || node.value.kind === "boolean";
  if (node.kind === "parentheses") return compatibleRowArgument(node.child);
  if (node.kind === "binary" && node.op === "&")
    return compatibleRowArgument(node.left) && compatibleRowArgument(node.right);
  return node.kind === "call" && node.name === "INDIRECT" && node.args.every(compatibleRowArgument);
}

/** Standard Sunday/Monday WEEKNUM modes agree; other modes differ in Calc. */
function compatibleWeeknum(node: FormulaNode): boolean {
  if (node.kind !== "call" || node.name !== "WEEKNUM" || node.args.length < 1 || node.args.length > 2
    || !compatibleArithmetic(node.args[0]!)) return false;
  const mode = node.args[1];
  return !mode || mode.kind === "literal" && mode.value.kind === "number" && [1, 2].includes(mode.value.value);
}

/** Numeric SUMIF criteria avoid Calc's text-pattern and date dialects. */
function compatibleSumif(node: FormulaNode): boolean {
  if (node.kind !== "call" || node.name !== "SUMIF" || node.args.length < 2 || node.args.length > 3) return false;
  const [range, criterion, sumRange = range] = node.args;
  if (range?.kind !== "reference" || sumRange?.kind !== "reference"
    || !compatibleArithmetic(range) || !compatibleArithmetic(sumRange)
    || range.label || sumRange.label) return false;
  // The evaluator requires equal-sized ranges; Calc also accepts a sum anchor.
  for (const axis of ["row", "column"] as const) {
    const size = (ref: typeof range) => (ref.last?.[axis]?.value ?? ref.first[axis]?.value ?? 0) - (ref.first[axis]?.value ?? 0);
    if (size(range) !== size(sumRange)) return false;
  }
  if (criterion?.kind !== "literal") return false;
  if (criterion.value.kind === "number") return true;
  if (criterion.value.kind !== "string") return false;
  const text = criterion.value.value;
  const operator = ["<=", ">=", "<>", "<", ">", "="].find(op => text.startsWith(op));
  const number = (operator ? text.slice(operator.length) : text).trim();
  return number.length > 0 && [...number].every(char => "0123456789.eE+-".includes(char)) && Number.isFinite(Number(number));
}

/** Dirty XLS reference expressions can be refreshed without admitting Calc's other function dialects. */
function compatibleXlsExpression(node: FormulaNode, options: FormulaParseOptions, insideName: boolean): boolean {
  if (compatibleArithmetic(node)) return true;
  switch (node.kind) {
    case "literal": return node.value.kind === "string" || node.value.kind === "boolean";
    case "unary": case "parentheses": return compatibleXlsExpression(node.child, options, insideName);
    case "binary": return ["+", "-", "*", "/", "^", "=", "&"].includes(node.op)
      && compatibleXlsExpression(node.left, options, insideName) && compatibleXlsExpression(node.right, options, insideName);
    case "name": {
      // Qualify direct named ranges and OFFSET/COUNTA ranges, not nested name dialects.
      if (insideName || node.workbook || node.sheet || node.relocation || !options.workbook) return false;
      const name = resolveName(options.workbook, node.name, options.position.sheet);
      if (!name) return false;
      const namedOptions = { ...options,
        position: name.position ?? { sheet: name.sheet ?? options.workbook.sheets[0]!.id, row: 0, column: 0 } };
      const parsed = parseExpression(name.expression, namedOptions);
      return parsed.ok && compatibleXlsExpression(parsed.document.root, namedOptions, true);
    }
    case "call": {
      if (!node.args.every(child => compatibleXlsExpression(child, options, insideName))) return false;
      switch (node.name) {
        case "NOW": case "TODAY": return node.args.length === 0;
        case "IF": return node.args.length >= 2 && node.args.length <= 3;
        case "ROW": return node.args.length <= 1;
        case "ISNA": return node.args.length === 1;
        case "CONCATENATE": case "COUNTA": return node.args.length > 0;
        case "OFFSET": return node.args.length >= 3 && node.args.length <= 5;
        case "INDEX": return node.args.length >= 2 && node.args.length <= 4;
        case "MATCH": return node.args.length === 3 && node.args[2]?.kind === "literal"
          && node.args[2].value.kind === "number" && node.args[2].value.value === 0;
        case "ADDRESS": {
          const [, , mode, a1, sheet] = node.args;
          return node.args.length >= 2 && node.args.length <= 5
            && (!mode || mode.kind === "literal" && mode.value.kind === "number" && [1, 2, 3, 4].includes(mode.value.value))
            && (!a1 || a1.kind === "literal" && (a1.value.kind === "boolean" && a1.value.value || a1.value.kind === "number" && a1.value.value === 1))
            && (!sheet || sheet.kind === "literal" && sheet.value.kind === "string" && !sheet.value.value.includes("["));
        }
        // ADDRESS supplies a local A1 reference, avoiding external/dialect-specific text.
        case "INDIRECT": return node.args.length === 1 && node.args[0]?.kind === "call" && node.args[0].name === "ADDRESS";
        default: return false;
      }
    }
    default: return false;
  }
}

export function calcFormulas(input: Input): NonNullable<EngineConfig["formulas"]> {
  const ignoreReferenceLineBreaks = "filename" in input && [".xlsx", ".xlsm", ".xltx", ".xltm"].some(extension => input.filename?.toLowerCase().endsWith(extension));
  const xlsInput = "filename" in input && input.filename?.toLowerCase().endsWith(".xls");
  return {
    async recalculate(book, context) {
      if ("filename" in input && input.filename?.toLowerCase().endsWith(".ods"))
        return recalculateWorkbook(book, context, { force: false, queueVolatile: false, dialect: "calc" });
      const preserved = new Map<string, Map<string, Cell>>();
      const calculated = await recalculateWorkbook({ ...book, sheets: book.sheets.map(sheet => {
        const caches = new Map<string, Cell>();
        preserved.set(sheet.id, caches);
        return { ...sheet, cells: sheet.cells.map(cell => {
          if (!cell.formula || !cell.cachedResult) return cell;
          const options = { workbook: book,
            position: { sheet: sheet.id, row: cell.row, column: cell.column }, signal: context.signal,
            maximumDepth: context.limits.formulaDepth };
          const parsed = parseExpression(cell.formula, options);
          if (parsed.ok) {
            const root = parsed.document.root;
            if (compatibleArithmetic(root) || compatibleWeeknum(root) || compatibleSumif(root)
              || xlsInput && root.kind === "call" && ["TODAY", "NOW"].includes(root.name) && root.args.length === 0
              || root.kind === "call" && root.name === "ROW" && root.args.every(compatibleRowArgument))
              return { ...cell, formulaDirty: true };
            // Keep compatible clean formulas in the dependency graph as well.
            if (xlsInput && compatibleXlsExpression(root, options, false)) return cell;
          }
          // Keep dialect-sensitive caches as values during calculation so dirty
          // arithmetic cannot enqueue their functions through dependency edges.
          caches.set(`${cell.row}:${cell.column}`, cell);
          const { formula: ignoredFormula, ...value } = cell;
          return { ...value, value: cell.cachedResult, formulaDirty: false };
        }) };
      }) }, context, { force: false, queueVolatile: false, ignoreCalculationMode: true,
        ignoreReferenceLineBreaks });
      const refresh = refreshXlsxPivotValues(calculated, context);
      let step = refresh.next();
      while (!step.done) { await yieldTurn(context.signal); step = refresh.next(); }
      return { ...step.value, sheets: step.value.sheets.map(sheet => ({ ...sheet,
        cells: sheet.cells.map(cell => preserved.get(sheet.id)?.get(`${cell.row}:${cell.column}`) ?? cell)
      })) };
    }
  };
}

/** Keep cells typed for CSV quoting while applying Calc's standard numeric formats. */
export const standardCsvFormatting: FormattingCapability = {
  async format(value, pattern, context, options) {
    if (value.kind === "number") return xlsxDisplayText(String(value.value), pattern, options?.dateSystem === "1904", false, value.format);
    return createFormattingCapability().format(value, pattern, context, options);
  }
};

/** Apply Calc calendar and clock formatting without changing stored numeric cells. */
export const xlsxFormatting: FormattingCapability = {
  async format(value, pattern, context, options) {
    let work = 0;
    const display = value.kind === "number" ? calcDateDisplay(value.value, pattern, {
      book: { dateSystem: options?.dateSystem ?? "1900" }, context, tick() {
        context.signal.throwIfAborted();
        if (++work > (context.limits.workbookWork ?? context.limits.inputBytes))
          throw new SsconvertError("resource-limit", "soffice date formatting work limit exceeded");
      }
    }, value.format) : undefined;
    return createFormattingCapability("decimal").format(display ? { ...value, kind: "number", value: display.value } : value,
      display?.pattern ?? pattern, context, display ? { ...options, dateSystem: "1904" } : options);
  }
};

/** Calc CSV uses textual signs and fraction spacing, not GOffice display layout. */
export const displayedCsvFormatting: FormattingCapability = {
  async format(value, pattern, context, options) {
    const precision = options?.generalDecimalPlaces;
    if (value.kind === "number" && pattern === "General" && precision !== undefined) {
      if (!Number.isSafeInteger(precision) || precision < 0 || precision > context.limits.outputBytes)
        throw new SsconvertError("resource-limit", "ODS CSV General decimal precision limit exceeded");
      value = { ...value, value: Number(fixedNumber(value.value, precision, false, 0, "decimal")) };
    }
    return xlsxFormatting.format(value, pattern, context, { ...options, unicodeMinus: false, displayLayout: false });
  }
};

export function starCalcCsvOptions(filterOptions?: string): { separator: string; quote: string; quoteAll: boolean; exportFormulas: boolean; saveAsShown: boolean; charset: string; sheet: number } {
  const parts = filterOptions?.split(",") ?? [];
  const separator = Number.parseInt(parts[0] ?? "44", 10);
  const quote = Number.parseInt(parts[1] ?? "34", 10);
  return {
    separator: Number.isFinite(separator) && separator > 0 ? String.fromCharCode(separator) : ",",
    quote: Number.isFinite(quote) && quote > 0 ? String.fromCharCode(quote) : '"',
    quoteAll: parts.length === 4 || parts[6] === "true",
    saveAsShown: !!filterOptions && parts[8] !== "false",
    sheet: Number.isSafeInteger(Number(parts[11])) && Number(parts[11]) >= -1 ? Number(parts[11]) : 0,
    charset: parts[2] || "76",
    exportFormulas: parts[9] === "true"
  };
}

/** One encoder per CSV output, including its optional initial UTF-16 signature. */
export function starCalcCsvEncoder(charset: string): { encode(text: string): Uint8Array } {
  if (charset === "65535") {
    let first = true;
    return { encode(text) {
      const offset = first ? 2 : 0;
      first = false;
      const bytes = new Uint8Array(offset + text.length * 2), view = new DataView(bytes.buffer);
      if (offset) view.setUint16(0, 0xfeff, true);
      for (let i = 0; i < text.length; i++) view.setUint16(offset + i * 2, text.charCodeAt(i), true);
      return bytes;
    } };
  }
  if (charset === "1" || charset === "12") {
    const mapping = new Map<string, number>(), table = singleByteTables[charset === "12" ? "iso-8859-1" : "windows-1252"]!;
    for (let byte = 0; byte < 256; byte++) {
      if (table[byte] !== "\uffff") mapping.set(table[byte]!, byte);
    }
    return { encode: text => Uint8Array.from(text, character => mapping.get(character) ?? 63) };
  }
  return new TextEncoder();
}

export async function convertSpreadsheet(
  bytes: Uint8Array,
  filename: string,
  target: "csv" | "xlsx" | "xls" | "ods" | "pdf" | "html",
  filterOptions: string | undefined,
  signal: AbortSignal,
  cellOnly = target === "csv"
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  await convertSpreadsheetStream({ kind: "stream", filename, source: [bytes] },
    { kind: "stream", sink: { async write(chunk) { chunks.push(chunk.slice()); } } }, target, filterOptions, signal, undefined, cellOnly);
  const output = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength; }
  return output;
}

/** Share import/export semantics while file callers supply ranges, sinks and backing storage. */
export async function convertSpreadsheetStream(input: Input, destination: Extract<Destination, { kind: "stream" }>, target: "csv" | "xlsx" | "xls" | "ods" | "pdf" | "html",
  filterOptions: string | undefined, signal: AbortSignal, workingFiles?: WorkingFiles, cellOnly = target === "csv"): Promise<void> {
  const csv = starCalcCsvOptions(filterOptions);
  const formulas = calcFormulas(input);
  const now = Date.now();
  const xlsInput = "filename" in input && !!input.filename?.toLowerCase().endsWith(".xls");
  const engine = createEngine({ formats: [calcOdsFormat, { ...xlsxFormat,
      services: xlsxFormat.services.map(service => target === "pdf" && service.direction === "read" ? { ...service,
        async probeSource(source, context) {
          const reader = await service.probeSource!(source, context);
          if (typeof reader === "boolean") return reader;
          return {
            async readSource(source: RangeSource, context: CapabilityContext) { return retainXlsxPhotos(await reader.readSource(source, context), source, context); },
            async readWorkbookSource(source: RangeSource, context: CapabilityContext) {
              const book = reader.readWorkbookSource ? await reader.readWorkbookSource(source, context) : await reader.readSource(source, context);
              if (!book) return book;
              return "metadata" in book ? { ...book, metadata: await retainXlsxPhotos(book.metadata, source, context) }
                : retainXlsxPhotos(book, source, context);
            }
          };
        },
        async read(bytes, context) { return retainXlsxPhotos(await service.read!(bytes, context), bytes, context); },
        async readSource(source, context) { return retainXlsxPhotos(await service.readSource!(source, context), source, context); },
        async readWorkbookSource(source, context) {
          const book = await service.readWorkbookSource!(source, context);
          if (!book) return book;
          return "metadata" in book ? { ...book, metadata: await retainXlsxPhotos(book.metadata, source, context) }
            : retainXlsxPhotos(book, source, context);
        }
      } : !xlsInput || !cellOnly && target !== "xlsx" || !service.writeStream ? service : { ...service,
        async *writeStream(book, options, context) {
          // Keep BIFF tabs and current cells when a chart has no XLSX representation.
          // The reader records this as an editable-conversion loss warning.
          yield* service.writeStream!({ ...book, unsupportedRecords: (book.unsupportedRecords ?? []).filter(record =>
            record.source !== "biff" || record.kind !== "non-worksheet") }, options, context);
        }
      })
    }, target === "pdf" || target === "xlsx" ? calcXlsFormat(target) : xlsFormat, { ...csvFormat,
      services: csvFormat.services.map(service => !service.writeStream ? service : { ...service,
        async *writeStream(book, options, context, selection) {
          yield* service.writeStream!(await formulas.recalculate(book, context), options, context, selection);
        }
      })
    }],
    codecs: target === "pdf" ? [calcPdf] : target === "html" ? [odsHtml] : [],
    ...(target === "pdf" ? { formatting: "filename" in input && [".xlsx", ".ods"].some(extension => input.filename?.toLowerCase().endsWith(extension)) ? xlsxFormatting : createFormattingCapability("decimal"), fonts: (await import("./calc-fonts.js")).calcFonts
    } : {}),
    ...(target === "html" ? { formatting: displayedCsvFormatting } : {}),
    formulas, clock: { now: () => now }, textGeneralNumber: calcTextGeneralNumber,
    ...(workingFiles ? { workingFiles } : {}),
    ...(target === "csv" ? { formatting: csv.saveAsShown ? displayedCsvFormatting : standardCsvFormatting } : {}) });
  const operation = { signal, async diagnostic(diagnostic: Diagnostic) {
    if (["pdf", "xlsx"].includes(target) && diagnostic.code === "odf-text-position-loss")
      throw new SsconvertError("unsupported-feature", diagnostic.message);
    if (!cellOnly && (["biff-activex-loss", "biff-picture-loss"].includes(diagnostic.code) || ["pdf", "html"].includes(target) && diagnostic.code === "biff-chart-loss"))
      throw new SsconvertError("unsupported-feature", diagnostic.message);
  } };
  let failed = true;
  try {
    const quotedOption = (value: string) => "'" + value.split("\\").join("\\\\").split("'").join("\\'") + "'";
    const encoder = starCalcCsvEncoder(csv.charset), decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    const transcodeCsv = target === "csv" && ["1", "12", "65535"].includes(csv.charset);
    await (target === "pdf" || target === "html" || target === "xlsx" && xlsInput ? engine.convert : engine.transcode)({ input,
      ...(xlsInput ? { importType: "Gnumeric_Excel:excel" } : {}),
      destination: transcodeCsv ? { kind: "stream", sink: {
      async write(bytes) { await destination.sink.write(encoder.encode(decoder.decode(bytes, { stream: true }))); }
    } } : destination,
      exportType: target === "csv" ? "Gnumeric_stf:stf_assistant" : target === "pdf" ? "soffice:calc-pdf" : target === "html" ? "soffice:ods-html" : target === "ods" ? "Gnumeric_OpenCalc:openoffice" : target === "xls" ? "Gnumeric_Excel:excel_biff8" : "Gnumeric_Excel:xlsx2",
      ...(target === "pdf" && singlePageSheets(filterOptions) ? {exportOptions: ["single-page-sheets=true"]} : {}),
      ...(target === "csv" ? { exportOptions: [
        "separator=" + quotedOption(csv.separator), "quote=" + quotedOption(csv.quote),
        "quoting-mode=" + (csv.quoteAll ? "text" : "auto"), "eol=unix", "format=preserve", "quoting-on-whitespace=false", "active-sheet="
      ] } : {})
    }, operation);
    if (transcodeCsv) await destination.sink.write(encoder.encode(decoder.decode()));
    failed = false;
  } finally { await engine.dispose().catch(error => { if (!failed) throw error; }); }
}
