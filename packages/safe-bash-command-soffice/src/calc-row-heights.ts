import fontkit, { type Font } from "@pdf-lib/fontkit";
import type { CapabilityContext, Sheet } from "@poe-code/spreadsheet-engine";
import { odfAttributes, odfChildren, odfNamespaces, odfObject } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { createFormattingCapability } from "@poe-code/spreadsheet-engine/formatting";
import { cellPrintStyle } from "@poe-code/spreadsheet-engine/rendering/print/cell-style";
import { createFontShaper } from "@poe-code/spreadsheet-engine/rendering/print/font-shaping";
import { normalizeFontText } from "@poe-code/spreadsheet-engine/rendering/print/font-normalization";
import { createPrintMerges } from "@poe-code/spreadsheet-engine/rendering/print/merges";
import { axisPaginator, printWork } from "@poe-code/spreadsheet-engine/rendering/print/pagination";
import { splitPrintLines } from "@poe-code/spreadsheet-engine/rendering/print/text-lines";
import { wrapPrintLine } from "@poe-code/spreadsheet-engine/rendering/print/wrap-lines";
import { calcFonts } from "./calc-fonts.js";

/** Resolve automatic text heights before pagination, preserving fixed row geometry. */
export async function calcRowHeights(sheet: Sheet, context: CapabilityContext): Promise<Sheet> {
  const xlsx = sheet.view?.xlsx || sheet.view?.xlsxDefaultStyle || sheet.view?.xlsxFormat;
  const displayScale = sheet.view?.odf || sheet.view?.xlsx || sheet.view?.biff ? 1 : 72 / 96;
  const tick = printWork(context), shaper = createFontShaper(context, tick);
  const formatting = context.formatting ?? createFormattingCapability();
  const fonts = new Map<string, { metrics: Font; supported: ReadonlySet<number> }>();
  let fontBytes = 0;
  const rows = new Map((sheet.rows ?? []).map(row => { tick(); return [row.index, row] as const; }));
  const measuredHeights = new Map<number, number>();
  const rotatedOptimalRows = new Set<number>();
  const merges = createPrintMerges(sheet.merges ?? [], tick);
  const columns = axisPaginator({ start: 0, end: 16383, usablePoints: 1,
    defaultSizePoints: typeof sheet.view?.defaultColumnWidth === "number" ? sheet.view.defaultColumnWidth : 48,
    ...(sheet.columns ? { items: sheet.columns } : {}) }, tick);
  try {
    for (const cell of sheet.cells) {
      tick();
      const row = rows.get(cell.row);
      if (row?.hidden || odfAttributes(row?.style?.gnumeric).HardSize === "1" || cell.value.kind === "blank") continue;
      const optimal = odfChildren(row?.style?.odf).some(property => {
        tick();
        return odfObject(property)?.name === "table-row-properties" &&
          ["true", "1"].includes(odfAttributes(property, odfNamespaces.style)["use-optimal-row-height"] ?? "");
      });
      if (!xlsx && !optimal) continue;
      // Do not auto-fit merged cells. Leave their explicit geometry intact.
      if (merges(cell.row).some(merge => { tick(); return cell.column >= merge.startColumn && cell.column <= merge.endColumn; })) continue;
      const canonical = odfObject(cell.style?.gnumeric);
      const style = cellPrintStyle(canonical ? { gnumeric: { ...canonical,
        attributes: (Array.isArray(canonical.attributes) ? canonical.attributes : []).filter(attribute => odfObject(attribute)?.name !== "Format") } } : undefined, tick);
      if (style.alignment === "fill") continue;
      const wrap = cell.value.kind === "string" && (style.wrap || style.alignment === "justify" ||
        style.verticalAlignment === "justify" || style.verticalAlignment === "distributed");
      const value = await formatting.format(cell.value, cell.format ?? "General", context);
      const explicitLines = splitPrintLines(value, tick);
      if (!optimal && style.rotation) continue;
      const width = columns.distance(cell.column, cell.column);
      if (!width) continue;
      const key = JSON.stringify([style.family, style.bold, style.italic]);
      let selected = fonts.get(key);
      if (!selected) {
        const bytes = await (context.fonts ?? calcFonts).resolve({ family: style.family, bold: style.bold, italic: style.italic,
          maxBytes: context.limits.inputBytes - fontBytes, signal: context.signal });
        if (!bytes) throw new Error("Calc row font unavailable");
        fontBytes += bytes.length;
        tick(bytes.length);
        const metrics = fontkit.create(bytes);
        await shaper.addFont(bytes, metrics);
        selected = { metrics, supported: new Set(metrics.characterSet) };
        fonts.set(key, selected);
      }
      const { metrics, supported } = selected;
      const measure = (value: string) => {
        let width = 0;
        for (const position of shaper.shape(metrics, normalizeFontText(value, supported, tick)).positions) {
          tick();
          // Use the painter’s hinted advances and display units.
          width += Math.round(position.xAdvance * style.size / metrics.unitsPerEm) * displayScale;
        }
        return width;
      };
      let indent = 0;
      if (style.indent && !["center", "justify", "distributed"].includes(style.alignment)) {
        for (const position of shaper.shape(metrics, normalizeFontText(" ", supported, tick)).positions) {
          tick();
          indent += position.xAdvance * style.size / metrics.unitsPerEm * displayScale * 3 * style.indent;
        }
      }
      let lines = 0, widest = 0;
      for (const line of explicitLines) {
        const wrapped = wrap && !style.rotation ? wrapPrintLine(line.text, Math.max(0, width - 5 - indent), measure, tick, true) : [line];
        lines += wrapped.length;
        if (style.rotation) for (const part of wrapped) { tick(); widest = Math.max(widest, measure(part.text)); }
      }
      // Match the painter's ascent/descent and reserve its one-point grid margin.
      const lineHeight = (metrics.ascent - metrics.descent) / metrics.unitsPerEm * style.size * displayScale;
      const angle = (style.rotation ?? 0) * Math.PI / 180;
      const measuredHeight = (style.rotation ? widest * Math.abs(Math.sin(angle)) + lineHeight * Math.abs(Math.cos(angle)) : lineHeight * lines) + 1;
      const height = Math.ceil(measuredHeight);
      measuredHeights.set(cell.row, Math.max(measuredHeights.get(cell.row) ?? 0, height));
      if (optimal && style.rotation) rotatedOptimalRows.add(cell.row);
      const current = row?.sizePoints ?? (typeof sheet.view?.defaultRowHeight === "number" ? sheet.view.defaultRowHeight : 12.75);
      // Avoid rounding an already fitting single line above its saved height.
      if ((!wrap && explicitLines.length === 1 ? measuredHeight : height) > current) rows.set(cell.row, { ...row, index: cell.row, sizePoints: height });
    }
    // Saved optimal heights are stale; use the tallest measured cell in rotated rows.
    for (const index of rotatedOptimalRows) {
      tick();
      rows.set(index, { ...rows.get(index), index, sizePoints: measuredHeights.get(index)! });
    }
    return { ...sheet, rows: [...rows.values()].sort((a, b) => { tick(); return a.index - b.index; }) };
  } finally {
    shaper.dispose();
  }
}
