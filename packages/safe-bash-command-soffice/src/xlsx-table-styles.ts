import { parseA1, type Cell, type ImportedValue, type Workbook, type Sheet } from "@poe-code/spreadsheet-engine";
import { SsconvertError, type CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { metadataNode, type MetadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { odfAttributes, odfChildren, odfObject } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { readXlsxDifferentialStyle } from "@poe-code/spreadsheet-format-xlsx/xlsx-styles";
import { printWork } from "@poe-code/spreadsheet-engine/rendering/print/pagination";

const node = (name: string, attributes: Record<string, string | number>, children: ImportedValue[] = [], text = ""): ImportedValue => ({
  name, namespace: "http://www.gnumeric.org/v10.dtd", text, children,
  attributes: Object.entries(attributes).map(([name, value]) => ({ name, namespace: "", value: String(value) }))
});
const child = (parent: MetadataNode | undefined, name: string) => parent?.children.find(c => c.name === name && c.namespace === parent.namespace);
const flag = (value: string | undefined) => value === "1" || value === "true";

/** Table styles are a presentation layer below direct and conditional formatting. */
export function xlsxTableSheets(book: Workbook, context: CapabilityContext): readonly Sheet[] {
  const tick = printWork(context);
  const records = (book.unsupportedRecords ?? []).filter(r => ["tableStyles", "dxfs", "theme"].includes(r.kind)).map(r => metadataNode(r.data, tick));
  const styles = records.find(r => r?.name === "tableStyles"), dxfs = records.find(r => r?.name === "dxfs"), theme = records.find(r => r?.name === "theme");
  let count = book.sheets.reduce((total, sheet) => total + sheet.cells.length, 0);
  return book.sheets.map(sheet => {
    if (sheet.visibility && sheet.visibility !== "visible") return sheet;
    const tables = (sheet.unsupportedRecords ?? []).filter(r => r.kind === "table").map(r => metadataNode(r.data, tick));
    if (!tables.length) return sheet;
    const cells = new Map<string, Cell>(sheet.cells.map(cell => { tick(); return [`${cell.row}:${cell.column}`, cell] as const; }));
    for (const table of tables) {
      tick();
      const info = child(table, "tableStyleInfo");
      if (!info?.attributes.name) continue;
      const style = styles?.children.find(s => s.name === "tableStyle" && s.attributes.name === info.attributes.name);
      const unsupported = () => new SsconvertError("unsupported-feature", `Unsupported XLSX table style: ${info.attributes.name}`);
      // Built-in styles have no custom definition. Do not silently print them plain.
      if (!style) throw unsupported();
      const refs = table!.attributes.ref?.split(":") ?? [], first = parseA1(refs[0] ?? ""), last = parseA1(refs[1] ?? refs[0] ?? "");
      if (!first || !last || refs.length > 2 || first.row > last.row || first.column > last.column) throw unsupported();
      const headers = Number(table!.attributes.headerRowCount ?? 1), totals = Number(table!.attributes.totalsRowCount ?? 0);
      if (![0, 1].includes(headers) || ![0, 1].includes(totals) || headers + totals > last.row - first.row + 1) throw unsupported();
      const elements = new Map(style.children.filter(e => e.name === "tableStyleElement").map(e => [e.attributes.type, e]));
      const supported = ["wholeTable", "firstColumnStripe", "secondColumnStripe", "firstRowStripe", "secondRowStripe", "lastColumn", "firstColumn", "headerRow", "totalRow", "firstHeaderCell", "lastHeaderCell", "firstTotalCell", "lastTotalCell"];
      const projected = new Map<string, ImportedValue>();
      for (const [type, element] of elements) {
        tick();
        if (!type || !supported.includes(type)) throw unsupported();
        if (element.attributes.dxfId === undefined) continue;
        const id = Number(element.attributes.dxfId), dxf = dxfs?.children[id];
        if (!Number.isInteger(id) || !dxf || dxf.name !== "dxf") throw unsupported();
        if (dxf.children.some(c => !["font", "fill", "border"].includes(c.name))) throw unsupported();
        projected.set(type, readXlsxDifferentialStyle(dxf, theme));
      }
      const stripeSize = (type: string) => {
        const size = Number(elements.get(type)?.attributes.size ?? 1);
        if (!Number.isSafeInteger(size) || size < 1) throw unsupported();
        return size;
      };
      const rowSizes = [stripeSize("firstRowStripe"), stripeSize("secondRowStripe")], colSizes = [stripeSize("firstColumnStripe"), stripeSize("secondColumnStripe")];
      for (let row = first.row; row <= last.row; row++) for (let column = first.column; column <= last.column; column++) {
        tick();
        const key = `${row}:${column}`, previous = cells.get(key);
        if (!previous && ++count > context.limits.cells) throw new SsconvertError("resource-limit", "Calc table style cell limit exceeded");
        const cell: Cell = previous ?? { row, column, value: { kind: "blank" } };
        const original = cell.style?.gnumeric, attributes = { ...odfAttributes(original) };
        const originalFont = odfChildren(original).find(c => odfObject(c)?.name === "Font");
        const font = { ...odfAttributes(originalFont) };
        const borders = new Map(odfChildren(odfChildren(original).find(c => odfObject(c)?.name === "StyleBorder"))
          .map(edge => [String(odfObject(edge)?.name), edge]));
        let family = String(odfObject(originalFont)?.text ?? "");
        const apply = (type: string, top: number, bottom: number, left = first.column, right = last.column) => {
          const value = projected.get(type);
          if (!value) return;
          Object.assign(attributes, odfAttributes(value));
          for (const part of odfChildren(value)) {
            if (odfObject(part)?.name === "Font") {
              Object.assign(font, odfAttributes(part));
              family = String(odfObject(part)?.text || family);
            } else if (odfObject(part)?.name === "StyleBorder") {
              const edges = new Map(odfChildren(part).map(e => [String(odfObject(e)?.name), e]));
              for (const [name, source] of [["Top", row === top ? "Top" : "Horizontal"], ["Bottom", row === bottom ? "Bottom" : "Horizontal"], ["Left", column === left ? "Left" : "Vertical"], ["Right", column === right ? "Right" : "Vertical"]]) {
                const edge = edges.get(source!);
                if (edge) borders.set(name!, node(name!, odfAttributes(edge)));
              }
            }
          }
        };
        apply("wholeTable", first.row, last.row);
        const dataTop = first.row + headers, dataBottom = last.row - totals;
        if (row >= dataTop && row <= dataBottom) {
          if (flag(info.attributes.showColumnStripes)) {
            const offset = (column - first.column) % (colSizes[0]! + colSizes[1]!), firstStripe = offset < colSizes[0]!;
            const left = column - (firstStripe ? offset : offset - colSizes[0]!);
            apply(firstStripe ? "firstColumnStripe" : "secondColumnStripe", dataTop, dataBottom, left, Math.min(last.column, left + colSizes[firstStripe ? 0 : 1]! - 1));
          }
          if (flag(info.attributes.showRowStripes)) {
            const offset = (row - dataTop) % (rowSizes[0]! + rowSizes[1]!), firstStripe = offset < rowSizes[0]!;
            const top = row - (firstStripe ? offset : offset - rowSizes[0]!);
            apply(firstStripe ? "firstRowStripe" : "secondRowStripe", top, Math.min(dataBottom, top + rowSizes[firstStripe ? 0 : 1]! - 1));
          }
        }
        if (flag(info.attributes.showLastColumn) && column === last.column) apply("lastColumn", first.row, last.row, column, column);
        if (flag(info.attributes.showFirstColumn) && column === first.column) apply("firstColumn", first.row, last.row, column, column);
        const special = headers && row === first.row ? "Header" : totals && row === last.row ? "Total" : undefined;
        if (special) {
          apply(special === "Header" ? "headerRow" : "totalRow", row, row);
          if (column === first.column) apply(`first${special}Cell`, row, row, column, column);
          if (column === last.column) apply(`last${special}Cell`, row, row, column, column);
        }
        // Non-default direct XF components outrank the table layer. A date-only
        // XF must not erase table fonts, fills or borders.
        const xf = odfAttributes(cell.style?.xlsx), base = odfAttributes(odfObject(sheet.view?.xlsxDefaultStyle)?.xlsx);
        const direct = (component: string) => flag(xf["apply" + component[0]!.toUpperCase() + component.slice(1, -2)])
          || xf[component] !== undefined && xf[component] !== (base[component] ?? "0");
        const originalAttributes = odfAttributes(original);
        if (direct("fontId")) { Object.assign(font, odfAttributes(originalFont)); family = String(odfObject(originalFont)?.text ?? family); if (originalAttributes.Fore) attributes.Fore = originalAttributes.Fore; }
        if (direct("fillId")) for (const property of ["Shade", "Back", "PatternColor"]) if (originalAttributes[property] !== undefined) attributes[property] = originalAttributes[property]!;
        if (direct("borderId")) {
          borders.clear();
          for (const edge of odfChildren(odfChildren(original).find(c => odfObject(c)?.name === "StyleBorder"))) borders.set(String(odfObject(edge)?.name), edge);
        }
        cells.set(key, { ...cell, style: { ...cell.style, gnumeric: node("Style", attributes, [
          ...odfChildren(original).filter(c => !["Font", "StyleBorder"].includes(String(odfObject(c)?.name))),
          node("Font", font, [], family), node("StyleBorder", {}, [...borders.values()])
        ]) } });
      }
    }
    return { ...sheet, cells: [...cells.values()].sort((a, b) => { tick(); return a.row - b.row || a.column - b.column; }) };
  });
}
