import { SsconvertError, type Cell } from "@poe-code/spreadsheet-engine";
import { renderCellText } from "@poe-code/spreadsheet-engine/formatting";
import { fixedNumber } from "@poe-code/spreadsheet-engine/formatting/number-format";
import { cellValueFormat } from "@poe-code/spreadsheet-engine/workbook/value-format";
import { createPrintBlankStyles } from "@poe-code/spreadsheet-engine/rendering/print/blank-styles";
import type { Codec } from "@poe-code/spreadsheet-engine/codecs/types";
import { odfAttributes, odfChildren, odfObject, odfNamespaces } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { calcCharts } from "./calc-charts.js";
import { calcShapes } from "./calc-shapes.js";
import { escapeHtmlText } from "./html-escape.js";

/** Render the used grid from A1; the ODS reader keeps repeated trailing blanks sparse. */
export const odsHtml: Codec = {
  id: "soffice:ods-html", description: "ODS HTML grid", extensions: ["html"],
  async write(book, _options, context) {
    const chunks: string[] = [];
    const encoder = new TextEncoder();
    let work = 0, size = 0;
    function tick() {
      context.signal.throwIfAborted();
      if (++work > (context.limits.workbookWork ?? context.limits.cells * 32))
        throw new SsconvertError("resource-limit", "ODS HTML work limit exceeded");
    }
    function put(text: string) {
      tick();
      size += encoder.encode(text).length;
      if (size > context.limits.outputBytes)
        throw new SsconvertError("resource-limit", "ODS HTML output limit exceeded");
      chunks.push(text);
    }
    put(`<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>Document</title><style>td { min-width: 4em; height: 1em; white-space: pre-wrap; }</style></head><body>\n`);
    for (const sheet of book.sheets) {
      if (sheet.visibility === "hidden" || sheet.visibility === "very-hidden") continue;
      const links: { row: number; column: number; rows: number; columns: number; href: string }[] = [];
      for (const record of sheet.unsupportedRecords ?? []) {
        tick();
        // Whole-table and whole-cell records duplicate the retained child records.
        if (record.source !== "Gnumeric_OpenCalc:openoffice" || ["table", "table-cell"].includes(record.kind)) continue;
        const data = odfObject(record.data);
        const pending = [data?.xml];
        while (pending.length) {
          tick();
          const node = pending.pop();
          if (odfObject(node)?.name === "detective" && odfObject(node)?.namespace === odfNamespaces.table)
            throw new SsconvertError("unsupported-feature", "ODS HTML export would lose formula-tracing arrows and range markers");
          if (record.kind === "p" && odfObject(node)?.name === "a" && [odfNamespaces.text, "http://openoffice.org/2000/text"].includes(String(odfObject(node)?.namespace))) {
            const href = odfAttributes(node, odfNamespaces.xlink).href;
            if (href) links.push({ row: Number(data?.row), column: Number(data?.column),
              rows: Number(data?.rows ?? 1), columns: Number(data?.columns ?? 1), href });
          }
          pending.push(...odfChildren(node));
        }
      }
      const pictures = [...await calcCharts(book, sheet, context), ...await calcShapes(book, sheet, context, "html")]
        .flatMap(record => odfChildren(record.data)).map(picture => {
          tick();
          const [x = 0, y = 0, width = 0, height = 0] = odfAttributes(picture).ObjectOffset!.split(" ").map(Number);
          const content = String(odfObject(odfChildren(picture).find(child => odfObject(child)?.name === "Content"))?.text ?? "");
          return { x, y, width, height, content };
        });
      let drawingWidth = 0, drawingHeight = 0;
      for (const picture of pictures) {
        tick(); drawingWidth = Math.max(drawingWidth, picture.x + picture.width); drawingHeight = Math.max(drawingHeight, picture.y + picture.height);
      }
      put(`<div style="position:relative;min-width:${drawingWidth}pt;min-height:${drawingHeight}pt">`);
      const cells = new Map<string, Cell>();
      const blankStyles = createPrintBlankStyles(sheet, () => [], tick);
      let lastRow = -1, lastColumn = -1;
      for (const cell of sheet.cells) {
        tick();
        const value = cell.cachedResult ?? cell.value;
        if (value.kind === "blank" || value.kind === "string" && !value.value) continue;
        cells.set(`${cell.row}:${cell.column}`, cell);
        lastRow = Math.max(lastRow, cell.row); lastColumn = Math.max(lastColumn, cell.column);
      }
      for (const merge of sheet.merges ?? []) {
        tick();
        if (!cells.has(`${merge.startRow}:${merge.startColumn}`)) continue;
        lastRow = Math.max(lastRow, merge.endRow); lastColumn = Math.max(lastColumn, merge.endColumn);
      }
      // Retain blank cell styles without letting them extend the used grid.
      for (const cell of sheet.cells) {
        tick();
        if (cell.row <= lastRow && cell.column <= lastColumn)
          cells.set(`${cell.row}:${cell.column}`, cell);
      }
      put(`<table cellspacing="0"><caption>${escapeHtmlText(sheet.name)}</caption>\n`);
      const columns = (sheet.columns ?? []).map(item => { tick(); return item; })
        .sort((a, b) => { tick(); return a.index - b.index; });
      if (columns.length && lastColumn >= 0) {
        put("<colgroup>");
        let columnIndex = 0;
        for (let column = 0; column <= lastColumn; column++) {
          tick();
          while (columnIndex < columns.length && columns[columnIndex]!.index + (columns[columnIndex]!.repetitions ?? 1) <= column) {
            tick(); columnIndex++;
          }
          const metadata = columns[columnIndex];
          const width = metadata && metadata.index <= column ? metadata.sizePoints : undefined;
          put(width === undefined ? "<col>" : `<col style="width:${width}pt">`);
        }
        put("</colgroup>\n");
      }
      const rows = (sheet.rows ?? []).map(item => { tick(); return item; })
        .sort((a, b) => { tick(); return a.index - b.index; });
      let rowIndex = 0;
      for (let row = 0; row <= lastRow; row++) {
        tick();
        while (rowIndex < rows.length && rows[rowIndex]!.index + (rows[rowIndex]!.repetitions ?? 1) <= row) {
          tick(); rowIndex++;
        }
        const metadata = rows[rowIndex];
        if (metadata && metadata.index <= row && metadata.hidden) continue;
        const height = metadata && metadata.index <= row ? metadata.sizePoints : undefined;
        put(height === undefined ? "<tr>" : `<tr style="height:${height}pt">`);
        for (let column = 0; column <= lastColumn; column++) {
          tick();
          const merge = sheet.merges?.find(range => {
            tick();
            return row >= range.startRow && row <= range.endRow && column >= range.startColumn && column <= range.endColumn;
          });
          if (merge && (row !== merge.startRow || column !== merge.startColumn)) continue;
          const cell = cells.get(`${row}:${column}`);
          let text = cell ? await renderCellText(cell, book, context, "preserve") : "";
          const value = cell?.cachedResult ?? cell?.value, precision = cell?.style?.odfDecimalPlaces;
          if (cell && value?.kind === "number" && (cell.format ?? "General") === "General"
            && cellValueFormat(cell) === undefined && typeof precision === "number") {
            if (!Number.isSafeInteger(precision) || precision < 0 || precision > context.limits.outputBytes)
              throw new SsconvertError("resource-limit", "ODS HTML General decimal precision limit exceeded");
            text = String(Number(fixedNumber(value.value, precision, false, 0, "decimal")));
          }
          // The reader has already resolved named, parent and default cell styles.
          const cellStyle = cell?.style ?? blankStyles.styleAt(row, column);
          const style = odfAttributes(cellStyle?.gnumeric);
          const background = style.Shade === "1" && style.Back
            ? "#" + style.Back.split(":").map(channel => (Number.parseInt(channel, 16) >>> 8).toString(16).padStart(2, "0")).join("")
            : undefined;
          const css = background ? [`background-color:${background}`] : [];
          const alignment: Readonly<Record<string, string>> = {
            GNM_HALIGN_LEFT: "left", GNM_HALIGN_CENTER: "center",
            GNM_HALIGN_RIGHT: "right", GNM_HALIGN_JUSTIFY: "justify"
          };
          if (style.HAlign && alignment[style.HAlign]) css.push(`text-align:${alignment[style.HAlign]}`);
          else if ((!style.HAlign || style.HAlign === "GNM_HALIGN_GENERAL") && value?.kind === "number")
            css.push("text-align:right");
          const borders = odfChildren(odfChildren(cellStyle?.gnumeric).find(child => {
            tick(); return odfObject(child)?.name === "StyleBorder";
          }));
          for (const border of borders) {
            tick();
            const side = String(odfObject(border)?.name);
            if (!["Top", "Bottom", "Left", "Right"].includes(side)) continue;
            const attributes = odfAttributes(border);
            // ODS resolves widths and line styles into these canonical border kinds.
            const line = ["", "0.75pt solid", "1.5pt solid", "0.75pt dashed", "0.75pt dashed",
              "3pt solid", "3pt double", "0.5pt dotted", "1.5pt dashed", "0.75pt dashed",
              "1.5pt dashed", "0.75pt dotted", "1.5pt dotted", "0.75pt dashed"][Number(attributes.Style ?? 0)];
            if (!line) continue;
            const color = (attributes.Color ?? "0:0:0").split(":")
              .map(channel => (Number.parseInt(channel, 16) >>> 8).toString(16).padStart(2, "0")).join("");
            css.push(`border-${side.toLowerCase()}:${line} #${color}`);
          }
          const fontNode = odfChildren(cellStyle?.gnumeric).find(child => {
            tick(); return odfObject(child)?.name === "Font";
          });
          const font = odfAttributes(fontNode), family = odfObject(fontNode)?.text;
          if (typeof family === "string" && family) {
            let escaped = "";
            for (const character of family) {
              tick();
              const code = character.codePointAt(0)!;
              escaped += character === "\\" || character === '"' ? "\\" + character
                : code < 32 || code === 127 ? `\\${code.toString(16)} ` : character;
            }
            css.push(`font-family:"${escaped}"`);
          }
          const fontSize = Number(font.Unit ?? 10);
          if (Number.isFinite(fontSize) && fontSize >= 0)
            css.push(`font-size:${fontSize}pt`);
          let content = escapeHtmlText(text);
          if (["1", "2", "3", "4"].includes(font.Underline ?? "")) content = `<u>${content}</u>`;
          if (font.Italic === "1") content = `<i>${content}</i>`;
          if (font.Bold === "1") content = `<b>${content}</b>`;
          const link = links.find(link => {
            tick(); return row >= link.row && row < link.row + link.rows && column >= link.column && column < link.column + link.columns;
          });
          if (link) content = `<a href="${escapeHtmlText(link.href)}">${content}</a>`;
          put(`<td${merge ? ` rowspan="${merge.endRow - row + 1}" colspan="${merge.endColumn - column + 1}"` : ""}${css.length ? ` style="${escapeHtmlText(css.join(";"))}"` : ""}>${content}</td>`);
          if (merge) column = merge.endColumn;
        }
        put("</tr>\n");
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
      put("</table>\n");
      for (const picture of pictures) {
        put(`<img alt="" src="data:image/${picture.content.startsWith("/9j/") ? "jpeg" : "png"};base64,${picture.content}" style="position:absolute;left:${picture.x}pt;top:${picture.y}pt;width:${picture.width}pt;height:${picture.height}pt">`);
      }
      put("</div>\n");
    }
    put("</body></html>\n");
    return new TextEncoder().encode(chunks.join(""));
  }
};
