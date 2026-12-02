import { decodeXlsxString } from "@poe-code/spreadsheet-engine/codecs/xlsx-strings";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { parseA1, SsconvertError, type CellValue, type Workbook } from "@poe-code/spreadsheet-engine";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";

const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
const child = (node: XmlElement, name: string) => node.children.find(n => n.localName === name);
type Item = { fields: [number, CellValue][]; type: string };

/** Refresh worksheet-backed sums in their saved layout; metadata remains editable. */
export function* refreshXlsxPivotValues(book: Workbook, context: CapabilityContext): Generator<void, Workbook> {
  const caches = new Map<string, XmlElement>();
  let work = 0;
  const tick = () => {
    context.signal.throwIfAborted();
    if (++work > (context.limits.workbookWork ?? context.limits.operations))
      throw new SsconvertError("resource-limit", "XLSX pivot refresh work limit exceeded");
  };
  const parse = (data: unknown): XmlElement | undefined => {
    if (!data || typeof data !== "object" || !("xml" in data) || typeof data.xml !== "string") return undefined;
    return parseXml(data.xml, { maxDepth: context.limits.xmlDepth ?? 256,
      maxNodes: context.limits.workbookNodes ?? context.limits.operations, onElement: tick });
  };
  for (const record of book.unsupportedRecords ?? []) {
    if (record.kind !== "pivotCacheDefinition") continue;
    const node = parse(record.data), data = record.data;
    if (node && data && typeof data === "object" && "cacheId" in data && typeof data.cacheId === "string")
      caches.set(data.cacheId, node);
  }
  if (!caches.size) return book;
  const sheets = [];
  for (const sheet of book.sheets) {
    const updates = new Map<string, CellValue>();
    for (const record of sheet.unsupportedRecords ?? []) {
      if (record.kind !== "pivotTableDefinition") continue;
      const pivot = parse(record.data);
      if (!pivot) continue;
      const cache = caches.get(attribute(pivot, "cacheId") ?? "");
      const source = cache && child(cache, "cacheSource"), location = child(pivot, "location");
      const worksheet = source && child(source, "worksheetSource");
      const sourceSheet = worksheet && book.sheets.find(s => s.name === attribute(worksheet, "sheet"));
      const sourceRef = worksheet && attribute(worksheet, "ref"), targetRef = location && attribute(location, "ref");
      const fields = child(pivot, "pivotFields")?.children ?? [], data = child(pivot, "dataFields")?.children ?? [];
      const cacheFields = cache && child(cache, "cacheFields")?.children;
      // Preserve existing behavior for layouts whose calculation is not implemented.
      if (!sourceSheet || !sourceRef || !targetRef || !location || !cacheFields || attribute(source!, "type") !== "worksheet"
        || data.length !== 1 || (attribute(data[0]!, "subtotal") ?? "sum") !== "sum"
        || (attribute(data[0]!, "showDataAs") ?? "normal") !== "normal"
        || child(pivot, "filters") || child(pivot, "pageFields") || child(pivot, "calculatedItems")
        || cacheFields.some(field => child(field, "fieldGroup") || attribute(field, "formula")
          || child(field, "sharedItems")?.children.some(item => !["n", "s", "b", "m"].includes(item.localName)))
        || fields.some(field => child(field, "items")?.children.some(item => ["1", "true"].includes(attribute(item, "h") ?? "")))) continue;
      const shared = cacheFields.map(field => (child(field, "sharedItems")?.children ?? []).map((item): CellValue => {
        const value = attribute(item, "v") ?? "";
        return item.localName === "n" ? { kind: "number", value: Number(value) }
          : item.localName === "b" ? { kind: "boolean", value: value === "1" }
          : item.localName === "m" ? { kind: "blank" } : { kind: "string", value: decodeXlsxString(value) };
      }));
      const axis = (name: "row" | "col"): Item[] | undefined => {
        const indices = (child(pivot, name + "Fields")?.children ?? []).map(field => Number(attribute(field, "x")));
        if (!indices.length) return [{ fields: [], type: "grand" }];
        if (indices.some(index => !Number.isSafeInteger(index) || index < 0 || !fields[index])) return undefined;
        const items = child(pivot, name + "Items")?.children;
        if (!items) return undefined;
        let previous: [number, CellValue][] = [];
        const result: Item[] = [];
        for (const item of items) {
          tick();
          const type = attribute(item, "t") ?? "data", repeat = Number(attribute(item, "r") ?? 0);
          if (!["data", "default", "sum", "grand", "blank"].includes(type)
            || !Number.isSafeInteger(repeat) || repeat < 0 || repeat > previous.length) return undefined;
          const selected = previous.slice(0, repeat);
          if (type !== "grand" && type !== "blank") for (const [offset, x] of item.children.entries()) {
            tick();
            const field = indices[repeat + offset];
            const member = field === undefined ? undefined : child(fields[field]!, "items")?.children[Number(attribute(x, "v") ?? 0)];
            const index = member && attribute(member, "x"), value = field === undefined || index === undefined ? undefined : shared[field]?.[Number(index)];
            if (field === undefined || !value) return undefined;
            selected.push([field, value]);
          }
          previous = selected;
          result.push({ fields: type === "grand" ? [] : selected, type });
        }
        return result;
      };
      const rows = axis("row"), columns = axis("col");
      if (!rows || !columns) continue;
      const [start, end = start] = sourceRef.split(":"), first = parseA1(start!), last = parseA1(end!);
      const [targetStart, targetEnd = targetStart] = targetRef.split(":"), origin = parseA1(targetStart!), extent = parseA1(targetEnd!);
      const firstRow = origin.row + Number(attribute(location, "firstDataRow") ?? 0);
      const firstColumn = origin.column + Number(attribute(location, "firstDataCol") ?? 0);
      const dataField = Number(attribute(data[0]!, "fld"));
      if (![firstRow, firstColumn, dataField].every(Number.isSafeInteger) || dataField < 0
        || first.column + dataField > last.column || firstRow < origin.row || firstColumn < origin.column
        || firstRow + rows.length - 1 > extent.row || firstColumn + columns.length - 1 > extent.column) continue;
      const sourceRows = new Map<number, Map<number, CellValue>>();
      for (const [index, cell] of sourceSheet.cells.entries()) {
        tick();
        if ((index + 1) % 256 === 0) yield;
        if (cell.row <= first.row || cell.row > last.row || cell.column < first.column || cell.column > last.column) continue;
        let values = sourceRows.get(cell.row);
        if (!values) { values = new Map(); sourceRows.set(cell.row, values); }
        values.set(cell.column - first.column, cell.value);
      }
      const matches = (item: Item, values: Map<number, CellValue>) => item.fields.every(([field, expected]) => {
        tick();
        const value = values.get(field) ?? { kind: "blank" };
        return value.kind === expected.kind && (value.kind === "blank" || expected.kind !== "blank" && value.value === expected.value);
      });
      const records = [...sourceRows.values()];
      for (const [r, row] of rows.entries()) {
        const matchingRows = [];
        for (const [index, values] of records.entries()) {
          tick();
          if ((index + 1) % 256 === 0) yield;
          if (matches(row, values)) matchingRows.push(values);
        }
        for (const [c, column] of columns.entries()) {
          tick();
          if (row.type === "blank" || column.type === "blank") continue;
          let sum = 0, count = 0;
          for (const [index, values] of matchingRows.entries()) {
            tick();
            if ((index + 1) % 256 === 0) yield;
            if (!matches(column, values)) continue;
            count++;
            const value = values.get(dataField);
            if (value?.kind === "number") sum += value.value;
          }
          updates.set(`${firstRow + r}:${firstColumn + c}`, count ? Number.isFinite(sum)
            ? { kind: "number", value: sum } : { kind: "error", value: "#NUM!" } : { kind: "blank" });
        }
        yield;
      }
    }
    sheets.push(updates.size ? { ...sheet, cells: sheet.cells.map(cell => {
      const value = updates.get(`${cell.row}:${cell.column}`);
      return value ? { ...cell, value } : cell;
    }) } : sheet);
  }
  return { ...book, sheets };
}
