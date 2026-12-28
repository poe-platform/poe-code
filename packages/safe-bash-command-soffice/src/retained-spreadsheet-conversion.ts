import type { XlsxHtmlColumns } from "./xlsx-html-columns.js";
import { starCalcCsvOptions, starCalcCsvEncoder, starCalcCsvMarker } from "./starcalc-csv.js";
import { formatA1, type Cell, type Range } from "@poe-code/spreadsheet-engine";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { PagedStorage, IntegerTable } from "@poe-code/safe-fs/storage";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { retainTextTable } from "./retained-text-table.js";
import { retainCsv } from "./retained-csv.js";
import { retainOfficeXml } from "./retained-docx.js";
import { docxDocumentPrefix, docxDocumentSuffix } from "./docx-parts.js";
import { xlsxMetadata, xlsxDocumentPrefix, xlsxDocumentSuffix } from "./xlsx-parts.js";
import { xlsxDateSerial } from "./xlsx-dates.js";
import { escapeHtmlText } from "./html-escape.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";

/** Keep spreadsheet structure and all encoded output in the caller's backing. */
export async function retainSpreadsheetConversion(storage: PagedStorage, source: SofficeSnapshot, context: RetainedSofficeContext,
  format: string, title: string, filter?: string, input: "xlsx" | "csv" | "text" | "markdown" = "xlsx"): Promise<SofficeSnapshot> {
  const { signal } = context, blocks = new RetainedOfficeBlocks(storage, signal);
  const { separator, quote, quoteAll, charset, saveAsShown, exportFormulas, includeBOM } = starCalcCsvOptions(filter);
  const sheetName = input === "csv" || input === "text" ? title : "Sheet1";
  let hasFormulas = false;
  const htmlLinks = input === "xlsx" && format === "html" ? [] as Map<string, string>[] : undefined;
  const htmlColumns = htmlLinks ? [] as XlsxHtmlColumns[] : undefined;
  const htmlRowHeights = htmlLinks ? [] as Map<number, number>[] : undefined;
  const htmlFonts = htmlLinks ? [] as { properties: IntegerTable; sizes: IntegerTable; families: IntegerTable; names: IntegerTable; borders: IntegerTable; borderText: IntegerTable }[] : undefined;
  const htmlMerges = htmlLinks ? [] as Range[][] : undefined;
  const htmlHiddenRows = htmlLinks ? [] as IntegerTable[] : undefined;
  const sheetNames = input === "xlsx" && (format === "html" || format === "pdf") ? [] as string[] : undefined;
  if (input === "text" || input === "markdown") await retainTextTable(storage, source, blocks, signal, input === "markdown");
  else if (input === "csv") hasFormulas = await retainCsv(storage, source, blocks, signal);
  else await (await import("./retained-xlsx.js")).retainXlsxText(storage, source, context, blocks, format === "csv" ? saveAsShown || "standard" : format === "html" || format === "pdf", format === "csv" && exportFormulas, sheetNames, format === "csv", htmlLinks, htmlFonts, htmlHiddenRows, htmlMerges, htmlRowHeights, htmlColumns);
  const snapshot = blocks.snapshot();
  let table = (await blocks.table(snapshot, 0))!;
  const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  async function* cellText(row: number, cell: number): AsyncGenerator<string> {
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    for await (const bytes of table.streamCell(row, cell)) for (let offset = 0; offset < bytes.length; offset += 4096) {
      signal.throwIfAborted(); yield decoder.decode(bytes.subarray(offset, offset + 4096), { stream: true });
    }
    yield decoder.decode();
  }
  let formulas: Map<string, string> | undefined;
  if (input === "csv" && format === "xlsx" && hasFormulas) {
    const { csvFormulaCell, calculateCsvFormulas } = await import("./csv-formulas.js");
    const cells: Cell[] = [];
    for (let row = 0; row < table.rows; row++) {
      const count = await table.cells(row);
      for (let column = 0; column < count; column++) {
        let text = "";
        for await (const chunk of cellText(row, column)) text += chunk;
        cells.push(csvFormulaCell(row, column, text, await table.isNumeric?.(row, column) ?? false));
      }
    }
    const calculation = calculateCsvFormulas(cells, signal, sheetName);
    let step = calculation.next();
    while (!step.done) { await yieldTurn(signal); step = calculation.next(); }
    formulas = step.value;
  }
  async function* markup(): AsyncGenerator<string> {
    const htmlCell = format === "html" ? (await import("./xlsx-html-font.js")).xlsxHtmlCell : undefined;
    if (format === "html") yield `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>${escapeHtmlText(title)}</title></head><body>\n`;
    else if (format === "docx") yield docxDocumentPrefix + "<w:tbl>";
    else if (format === "xlsx") yield xlsxDocumentPrefix;
    if (format === "html" && sheetNames) yield* (await import("./xlsx-sheets.js")).xlsxHtmlIndex(sheetNames);
    for (let index = 0; index < (format === "html" ? sheetNames?.length ?? 1 : 1); index++) {
      table = (await blocks.table(snapshot, index * 2))!;
      if (format === "html") {
        if (sheetNames?.[index] !== undefined) yield `<h1 id="sheet-${index + 1}">Sheet ${index + 1}: <em>${escapeHtmlText(sheetNames[index]!)}</em></h1>\n`;
        yield input === "xlsx" ? '<table cellspacing="0">\n' : "<table>\n";
        if (htmlColumns?.[index]) {
          let columns = table.rows ? table.columns : 0;
          for (const range of htmlMerges?.[index] ?? []) columns = Math.max(columns, range.endColumn + 1);
          yield* (await import("./xlsx-html-columns.js")).xlsxHtmlColumns(htmlColumns[index]!, columns, signal);
        }
      }
      const hidden: number[] = [];
      if (htmlMerges?.[index]?.length && htmlHiddenRows?.[index])
        for await (const [row] of htmlHiddenRows[index]!.entries()) { signal.throwIfAborted(); hidden.push(Number(row)); }
      const merges = htmlMerges?.[index]?.length
        ? (await import("./xlsx-html-merges.js")).xlsxHtmlMergeRows(htmlMerges[index]!, hidden, signal) : undefined;
      for (let row = 0; row < Math.max(table.rows, merges?.rows ?? 0); row++) {
        signal.throwIfAborted();
        if (await htmlHiddenRows?.[index]?.get(BigInt(row))) continue;
        if (format === "html") {
          const height = htmlRowHeights?.[index]?.get(row) ?? htmlRowHeights?.[index]?.get(-1);
          yield height === undefined ? "  <tr>" : `  <tr style="height:${height}pt">`;
        }
        else if (format === "docx") yield "<w:tr>";
        else if (format === "xlsx") yield `<row r="${row + 1}">`;
        else if (row) yield "\n";
        const cells = row < table.rows ? await table.cells(row) : 0;
        if (format === "csv" && row === 0 && cells) {
          let first = "";
          for await (const text of cellText(0, 0)) {
            first += text;
            if (first.length > 5) break;
          }
          let marker = starCalcCsvMarker(first, separator, quote);
          for (let cell = 1; marker !== undefined && cell < cells; cell++) {
            signal.throwIfAborted();
            for await (const text of cellText(0, cell)) if (text.length) { marker = undefined; break; }
          }
          if (marker !== undefined) { yield marker; continue; }
        }
        const spans = merges?.at(row) ?? [];
        const columns = Math.max(cells, (spans.at(-1)?.endColumn ?? -1) + 1);
        let spanIndex = 0;
        for (let cell = 0; cell < columns; cell++) {
          signal.throwIfAborted();
          while (spans[spanIndex] && spans[spanIndex]!.endColumn < cell) spanIndex++;
          const span = spans[spanIndex]?.startColumn === cell ? spans[spanIndex] : undefined;
          if (span && span.row !== row) { cell = span.endColumn; continue; }
          const covered = span && span.startRow !== row;
          if (format === "csv") {
            if (cell) yield separator;
            let quoted = !!quote && quoteAll && (await table.isText?.(row, cell) ?? true);
            if (quote && !quoted) for await (const text of cellText(row, cell)) if (text.includes(separator) || text.includes(quote) || text.includes("\n") || text.includes("\r")) { quoted = true; break; }
            if (quoted) yield quote;
            for await (const text of cellText(row, cell)) yield quoted ? text.replaceAll(quote, quote + quote) : text;
            if (quoted) yield quote;
          } else if (!["html", "docx", "xlsx"].includes(format)) {
            if (cell) yield "\t";
            yield* cellText(row, cell);
          } else {
            const numeric = input === "csv" && format === "xlsx" && await table.isNumeric?.(row, cell);
            const href = covered ? undefined : htmlLinks?.[index]?.get(formatA1(row, cell));
            if (format === "html") {
              const key = (BigInt(row) << 32n) + BigInt(cell), font = htmlFonts?.[index];
              const properties = covered ? 0n : (await font?.properties.get(key) ?? 0n) | ((await font?.sizes.get(key) ?? 0n) << 64n);
              const familyId = covered ? 0n : await font?.families.get(key) ?? 0n;
              let family: string | undefined;
              if (familyId && font) {
                const position = Number(await font.names.get((familyId - 1n) * 2n) ?? 0n);
                const size = Number(await font.names.get((familyId - 1n) * 2n + 1n) ?? 0n);
                const decoder = new TextDecoder();
                family = "";
                for (let offset = 0; offset < size; offset += 16384) {
                  signal.throwIfAborted();
                  family += decoder.decode(await storage.read(position + offset, Math.min(16384, size - offset)), { stream: true });
                }
                family += decoder.decode();
              }
              const borderId = covered ? 0n : await font?.borders.get(key) ?? 0n;
              let borders: string | undefined;
              if (borderId && font) {
                const position = Number(await font.borderText.get((borderId - 1n) * 2n) ?? 0n);
                const size = Number(await font.borderText.get((borderId - 1n) * 2n + 1n) ?? 0n);
                if (size) borders = new TextDecoder().decode(await storage.read(position, size));
              }
              yield htmlCell!(properties, span ? span.endColumn - cell + 1 : 1, span?.rowspan, family, borders);
              if (href !== undefined) yield `<a href="${escapeHtmlText(href)}">`;
            }
            else if (format === "docx") yield "<w:tc><w:p><w:r><w:t>";
            else {
              let letters = "";
              for (let column = cell + 1; column > 0; column = Math.floor((column - 1) / 26)) letters = String.fromCharCode(65 + (column - 1) % 26) + letters;
              const formula = formulas?.get(`${row}:${cell}`);
              if (formula !== undefined) {
                yield `<c r="${letters}${row + 1}" ${formula}`;
                continue;
              }
              if (input === "csv") {
                let candidate = "";
                for await (const text of cellText(row, cell)) {
                  candidate += text;
                  if (candidate.length > 10) break;
                }
                if (candidate === "") continue;
                const serial = xlsxDateSerial(candidate);
                if (serial !== undefined) {
                  yield `<c r="${letters}${row + 1}" s="1" t="n"><v>${serial}</v></c>`;
                  continue;
                }
              }
              yield `<c r="${letters}${row + 1}" t="${numeric ? 'n"><v>' : 'inlineStr"><is><t>'}`;
            }
            if (cell < cells && !covered) for await (const text of cellText(row, cell)) yield format === "html" ? escapeHtmlText(text) : escapeXml(text);
            if (href !== undefined) yield "</a>";
            yield format === "html" ? "</td>" : format === "docx" ? "</w:t></w:r></w:p></w:tc>" : numeric ? "</v></c>" : "</t></is></c>";
          }
          if (span) cell = span.endColumn;
        }
        if (format === "csv") for (let cell = cells; cell < table.columns; cell++) {
          signal.throwIfAborted();
          if (cell) yield separator;
        }
        if (format === "html") yield "</tr>\n";
        else if (format === "docx") yield "</w:tr>";
        else if (format === "xlsx") yield "</row>";
      }
      if (format === "html") yield "</table>\n";
    }
    if (format === "html") yield "</body></html>\n";
    else if (format === "docx") yield "</w:tbl>" + docxDocumentSuffix;
    else if (format === "xlsx") yield xlsxDocumentSuffix;
    else yield "\n";
  }
  async function* chunks(): AsyncGenerator<Uint8Array> {
    const encoder = format === "csv" ? starCalcCsvEncoder(charset, includeBOM) : new TextEncoder();
    for await (const text of markup()) {
      const bytes = encoder.encode(text);
      for (let offset = 0; offset < bytes.length; offset += 16384) { signal.throwIfAborted(); yield bytes.subarray(offset, offset + 16384); }
    }
  }
  const archive = format === "pdf" ? await (await import("./retained-pdf.js")).retainTextPdf(storage, blocks, snapshot, title, context, filter)
    : format === "docx" ? await retainOfficeXml(storage, chunks(), signal)
    : format === "xlsx" ? await retainOfficeXml(storage, chunks(), signal, { metadata: xlsxMetadata(sheetName), documentPath: "xl/worksheets/sheet1.xml" }) : undefined;
  const output = archive ? () => archive.read() : chunks;
  let size = archive?.size ?? 0;
  if (!archive) for await (const bytes of output()) {
    size += bytes.length; if (!Number.isSafeInteger(size)) throw new RangeError("Output exceeds safe storage addressing");
  }
  const position = storage.allocate(size); let written = 0;
  for await (const bytes of output()) for (let offset = 0; offset < bytes.length; offset += 16384) {
    signal.throwIfAborted(); const part = bytes.subarray(offset, offset + 16384);
    await storage.write(position + written, part); written += part.length;
  }
  return { position, size };
}
