import fontkit from "@pdf-lib/fontkit";
import type { CapabilityContext, Workbook } from "@poe-code/spreadsheet-engine";
import type { FormatProvider } from "@poe-code/spreadsheet-engine/codecs/types";
import { xlsxColumnWidthPoints } from "@poe-code/spreadsheet-engine/codecs/excel-column-width";
import { odfObject } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { cellPrintStyle } from "@poe-code/spreadsheet-engine/rendering/print/cell-style";
import { xlsFormat } from "@poe-code/spreadsheet-format-xls";
import { calcFonts } from "./calc-fonts.js";

export function calcXlsFormat(target: "pdf" | "xlsx"): FormatProvider {
  async function widths(book: Workbook, context: CapabilityContext): Promise<Workbook> {
    const style = cellPrintStyle({ gnumeric: book.view?.defaultStyle ?? null }, () => context.signal.throwIfAborted());
    const bytes = await calcFonts.resolve({ family: style.family, bold: style.bold, italic: style.italic,
      maxBytes: context.limits.inputBytes, signal: context.signal });
    if (!bytes) throw new Error("Calc default font unavailable");
    const font = fontkit.create(bytes);
    let digitTwips = 0;
    for (const digit of "0123456789") digitTwips = Math.max(digitTwips,
      Math.round(font.glyphForCodePoint(digit.codePointAt(0)!).advanceWidth * style.size / font.unitsPerEm * 20));
    return { ...book, sheets: book.sheets.map(sheet => {
      context.signal.throwIfAborted();
      // BIFF COLINFO retains character widths alongside portable geometry.
      // PDF layout must measure them with the same Normal font as defaults.
      if (target === "pdf" && sheet.columns) sheet = { ...sheet, columns: sheet.columns.map(column => {
        context.signal.throwIfAborted();
        const width = column.style?.xlsxWidth;
        return typeof width === "number" ? { ...column, sizePoints: Math.trunc(width * digitTwips - 0.5) / 20 } : column;
      }) };
      const records = sheet.unsupportedRecords ?? [];
      const record = records.find(r => r.source === "biff" && r.kind === "STANDARDWIDTH")
        ?? records.find(r => r.source === "biff" && r.kind === "DEFCOLWIDTH");
      const data = odfObject(record?.data), hex = data?.bytes;
      if (typeof hex !== "string" || hex.length < 4) return sheet;
      const value = Number.parseInt(hex.slice(0, 2), 16) + Number.parseInt(hex.slice(2, 4), 16) * 256;
      // Calc's BIFF DEFCOLWIDTH correction is expressed in 1/256 digits and
      // depends on the Normal font height (XclTools::GetXclDefColWidthCorrection).
      const characters = record!.kind === "STANDARDWIDTH" ? value
        : value * 256 + Math.trunc(40960 / Math.max(style.size * 20 - 15, 60) + 50);
      const twips = Math.trunc(characters * digitTwips / 256 - 0.5);
      // Encode the measured physical
      // width back into character units so native readers recover the same size.
      const width = target === "pdf" ? twips / 20
        : Math.trunc((twips + 0.5) * 256 / digitTwips) / 256 * xlsxColumnWidthPoints(style.family, style.size);
      return { ...sheet, view: { ...sheet.view, defaultColumnWidth: width } };
    }) };
  }
  return { ...xlsFormat, services: xlsFormat.services.map(service => service.direction !== "read" ? service : {
    ...service,
    async read(bytes, context, encoding) { return widths(await service.read!(bytes, context, encoding), context); },
    ...(service.readSource ? { async readSource(source, context, encoding) { return widths(await service.readSource!(source, context, encoding), context); } } : {}),
    ...(service.readWorkbookSource ? { async readWorkbookSource(source, context, encoding) {
      const book = await service.readWorkbookSource!(source, context, encoding);
      if (!book) return book;
      return "metadata" in book ? { ...book, metadata: await widths(book.metadata, context) } : widths(book, context);
    } } : {})
  }) };
}
