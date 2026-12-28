import { createEngine, type WorkingFiles } from "safe-bash-command-ssconvert/core";
import type { Input, Cell, Sheet } from "@poe-code/spreadsheet-engine";
import type { Codec } from "@poe-code/spreadsheet-engine/codecs/types";
import { odfAttributes } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { csvFormat } from "@poe-code/spreadsheet-format-csv";
import { calcOdsFormat } from "./ods-formulas.js";
import { xlsxFormat } from "@poe-code/spreadsheet-format-xlsx";
import type { ByteSink } from "safe-bash-contracts/io";
import { calcFormulas, standardCsvFormatting, displayedCsvFormatting } from "./spreadsheet.js";
import { starCalcCsvOptions, starCalcCsvEncoder, starCalcCsvStream } from "./starcalc-csv.js";
import { calcTextGeneralNumber } from "./xlsx-dates.js";

/** Route each worksheet's CSV stream to its own output without buffering cells. */
export async function convertCsvSheets(input: Input, filter: string | undefined, signal: AbortSignal,
  openSheet: (name: string) => ByteSink, workingFiles: WorkingFiles): Promise<void> {
  const formulas = calcFormulas(input);
  const now = Date.now();
  const csv = starCalcCsvOptions(filter);
  const exporter = csvFormat.services.find(service => service.direction === "write" && service.id === "stf_assistant")!;
  let sink: ByteSink;
  const writeSheets: NonNullable<Codec["writeWorkbookSource"]> = async function* (source, options, context) {
    if (csv.saveAsShown) {
      const original = source;
      source = { ...source, async *cells(id) {
        for await (const cell of original.cells(id)) {
          context.signal.throwIfAborted();
          // Resolve implicit system dates; explicit definitions can reuse builtin IDs.
          const formatId = cell.style?.xlsxExplicitNumberFormat ? undefined : odfAttributes(cell.style?.xlsx).numFmtId;
          const format = formatId === "14" ? "m/d/yyyy" : formatId === "22" ? "m/d/yyyy h:mm" : undefined;
          yield format ? { ...cell, format } : cell;
        }
      } };
    }
    const sheets = csv.sheet === -1 ? source.metadata.sheets : source.metadata.sheets.slice(csv.sheet - 1, csv.sheet);
    if (!sheets.length) throw new RangeError(`Worksheet ${csv.sheet} does not exist`);
    for (const sheet of sheets) {
      context.signal.throwIfAborted();
      // Sheet names are filenames here, never paths supplied by the workbook.
      if (sheet.name.includes("/") || sheet.name.includes("\\") || sheet.name.includes("\0"))
        throw new Error(`Invalid worksheet filename: ${sheet.name}`);
      sink = openSheet(sheet.name);
      const encoder = starCalcCsvEncoder(csv.charset, csv.includeBOM), decoder = new TextDecoder("utf-8", { ignoreBOM: true });
      for await (const bytes of starCalcCsvStream(exporter.writeWorkbookSource!(source, options, context, { sheets: [sheet.id] }),
        source.cells(sheet.id), csv.separator, csv.quote, signal))
        yield encoder.encode(decoder.decode(bytes, { stream: true }));
      yield encoder.encode(decoder.decode());
    }
  };
  const engine = createEngine({ clock: { now: () => now }, textGeneralNumber: calcTextGeneralNumber, formats: [calcOdsFormat, xlsxFormat, { ...csvFormat, services: [{ ...exporter,
    async *writeWorkbookSource(source, options, context) {
      if (source.metadata.unsupportedRecords?.some(record => record.kind === "pivotCacheDefinition")) {
        const sheets: Sheet[] = [];
        for (const sheet of source.metadata.sheets) {
          const cells: Cell[] = [];
          for await (const cell of source.cells(sheet.id)) { context.signal.throwIfAborted(); cells.push(cell); }
          sheets.push({ ...sheet, cells });
        }
        const book = await formulas.recalculate({ ...source.metadata, sheets }, context);
        source = { ...source, async *cells(id) { yield* book.sheets.find(sheet => sheet.id === id)!.cells; } };
      }
      yield* writeSheets(source, options, context);
    },
    async *writeStream(book, options, context) {
      book = await formulas.recalculate(book, context);
      yield* writeSheets({ metadata: book, async *cells(id) {
        yield* book.sheets.find(sheet => sheet.id === id)!.cells;
      } }, options, context);
    }
  }] }], workingFiles, formatting: csv.saveAsShown ? displayedCsvFormatting : standardCsvFormatting });
  const quoted = (value: string) => "'" + value.replaceAll("\\", "\\\\").replaceAll("'", "\\'") + "'";
  let failed = true;
  try {
    await engine.transcode({ input, destination: { kind: "stream", sink: { async write(bytes) { await sink.write(bytes); } } },
      exportType: "Gnumeric_stf:stf_assistant", exportOptions: [
        "separator=" + quoted(csv.separator), "quote=" + quoted(csv.quote),
        "quoting-mode=" + (csv.quoteAll ? "text" : "auto"), "eol=unix", "format=preserve", "quoting-on-whitespace=false"
      ] }, { signal });
    failed = false;
  } finally { await engine.dispose().catch(error => { if (!failed) throw error; }); }
}
