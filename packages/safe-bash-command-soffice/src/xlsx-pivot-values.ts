import { decodeXlsxString } from "@poe-code/spreadsheet-engine/codecs/xlsx-strings";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { parseA1, SsconvertError, type CellValue, type Workbook } from "@poe-code/spreadsheet-engine";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";

const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
const child = (node: XmlElement, name: string) => node.children.find(n => n.localName === name);
type Item = { fields: [number, CellValue][]; type: string; measure?: number };

/** Refresh worksheet-backed members and sums; metadata remains editable. */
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
      const unsupported = () => new SsconvertError("unsupported-feature", "XLSX pivot refresh requires a compatible saved layout");
      const multiple = data.length > 1;
      const rowFields = child(pivot, "rowFields")?.children ?? [];
      const measuresOnRows = rowFields.length === 1 && attribute(rowFields[0]!, "x") === "-2"
        && ["1", "true"].includes(attribute(pivot, "dataOnRows") ?? "");
      // Other multi-measure layouts must not silently export stale amounts.
      if (multiple && !measuresOnRows) throw unsupported();
      // Keep the existing single-measure behavior for unsupported calculations.
      if (!sourceSheet || !sourceRef || !targetRef || !location || !cacheFields || attribute(source!, "type") !== "worksheet"
        || !data.length || data.some(field => (attribute(field, "subtotal") ?? "sum") !== "sum"
          || (attribute(field, "showDataAs") ?? "normal") !== "normal")
        || child(pivot, "filters") || child(pivot, "pageFields") || child(pivot, "calculatedItems")
        || cacheFields.some(field => child(field, "fieldGroup") || attribute(field, "formula")
          || child(field, "sharedItems")?.children.some(item => !["n", "s", "b", "m"].includes(item.localName)))
        || fields.some(field => child(field, "items")?.children.some(item => ["1", "true"].includes(attribute(item, "h") ?? "")))) {
        if (multiple) throw unsupported();
        continue;
      }
      const shared = cacheFields.map(field => (child(field, "sharedItems")?.children ?? []).map((item): CellValue => {
        const value = attribute(item, "v") ?? "";
        return item.localName === "n" ? { kind: "number", value: Number(value) }
          : item.localName === "b" ? { kind: "boolean", value: value === "1" }
          : item.localName === "m" ? { kind: "blank" } : { kind: "string", value: decodeXlsxString(value) };
      }));
      const axis = (name: "row" | "col"): Item[] | undefined => {
        const indices = (child(pivot, name + "Fields")?.children ?? []).map(field => Number(attribute(field, "x")));
        if (!indices.length) return [{ fields: [], type: "grand" }];
        if (name === "row" && measuresOnRows) {
          const items = child(pivot, "rowItems")?.children ?? [];
          const measures = items.map(item => Number(attribute(item, "i") ?? 0));
          if (items.length !== data.length || new Set(measures).size !== data.length
            || items.some(item => (attribute(item, "t") ?? "data") !== "data")
            || measures.some(index => !Number.isSafeInteger(index) || index < 0 || index >= data.length)) return undefined;
          return measures.map(measure => ({ fields: [], type: "data", measure }));
        }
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
      if (!rows || !columns) { if (multiple) throw unsupported(); continue; }
      const [start, end = start] = sourceRef.split(":"), first = parseA1(start!), last = parseA1(end!);
      const [targetStart, targetEnd = targetStart] = targetRef.split(":"), origin = parseA1(targetStart!), extent = parseA1(targetEnd!);
      const firstRow = origin.row + Number(attribute(location, "firstDataRow") ?? 0);
      const firstColumn = origin.column + Number(attribute(location, "firstDataCol") ?? 0);
      const dataFields = data.map(field => Number(attribute(field, "fld")));
      if (![firstRow, firstColumn, ...dataFields].every(Number.isSafeInteger)
        || dataFields.some(field => field < 0 || first.column + field > last.column) || firstRow < origin.row || firstColumn < origin.column
        || firstRow + rows.length - 1 > extent.row || firstColumn + columns.length - 1 > extent.column) { if (multiple) throw unsupported(); continue; }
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
      // A saved axis is safe to reuse only while it still covers the source tuples.
      // Rebind its detail slots and subtotal prefixes together, before writing amounts.
      const refreshAxis = (items: Item[], name: "row" | "col") => {
        const indices = (child(pivot, name + "Fields")?.children ?? []).map(field => Number(attribute(field, "x")));
        if (!indices.length || name === "row" && measuresOnRows) return;
        const key = (values: Item["fields"]) => JSON.stringify(values.map(([field, value]) =>
          [field, value.kind, value.kind === "blank" ? null : value.value]));
        const current = new Map<string, Item["fields"]>();
        for (const values of records) {
          tick();
          const tuple: Item["fields"] = indices.map(field => [field, values.get(field) ?? { kind: "blank" }]);
          current.set(key(tuple), tuple);
        }
        const details = items.filter(item => item.type === "data");
        const saved = new Set(details.map(item => key(item.fields)));
        if (current.size === saved.size && [...current.keys()].every(value => saved.has(value))) return;
        const unsupported = () => new SsconvertError("unsupported-feature", "XLSX pivot member refresh requires a compatible saved layout");
        // Changing the footprint could overwrite ordinary worksheet cells. Refuse
        // layouts we cannot safely rebind instead of emitting inconsistent totals.
        const shrink = multiple && indices.length === 1 && items.every(item => item.type === "data")
          && current.size < details.length;
        if ((!shrink && details.length !== current.size) || details.some(item => item.fields.length !== indices.length)
          || items.some(item => item.type === "blank")
          || (name === "row" ? firstColumn - origin.column < indices.length : firstRow - origin.row < indices.length)) throw unsupported();
        const orders = indices.map((field, depth) => {
          const order = new Map<string, number>();
          // Field items carry the saved manual order, independently of cache indices.
          for (const item of child(fields[field]!, "items")?.children ?? []) {
            tick();
            const index = attribute(item, "x"), value = index === undefined ? undefined : shared[field]?.[Number(index)];
            if (value) order.set(key([[field, value]]), order.size);
          }
          for (const tuple of current.values()) {
            tick();
            const member = key([tuple[depth]!]);
            if (!order.has(member)) order.set(member, order.size);
          }
          return order;
        });
        const tuples = [...current.values()].sort((a, b) => {
          tick();
          for (let i = 0; i < indices.length; i++) {
            const sortType = attribute(fields[indices[i]!]!, "sortType");
            if (sortType !== "ascending" && sortType !== "descending") {
              const comparison = orders[i]!.get(key([a[i]!]))! - orders[i]!.get(key([b[i]!]))!;
              if (comparison) return comparison;
              continue;
            }
            const left = a[i]![1], right = b[i]![1];
            const comparison = left.kind === "number" && right.kind === "number" ? left.value - right.value
              : String(left.kind === "blank" ? "" : left.value).localeCompare(String(right.kind === "blank" ? "" : right.value));
            if (comparison) return sortType === "descending" ? -comparison : comparison;
          }
          return 0;
        });
        if (shrink) {
          for (const [index, item] of items.entries()) {
            tick();
            const next = tuples[index];
            item.fields = next ?? [];
            if (!next) item.type = "blank";
            const row = name === "row" ? firstRow + index : firstRow - 1;
            const column = name === "row" ? origin.column : firstColumn + index;
            updates.set(`${row}:${column}`, next?.[0]?.[1] ?? { kind: "blank" });
          }
          return;
        }
        const prefixes = new Map<string, Item["fields"]>();
        const reversePrefixes = new Map<string, string>();
        for (const [index, item] of details.entries()) {
          for (let depth = 1; depth <= indices.length; depth++) {
            tick();
            const old = key(item.fields.slice(0, depth)), next = tuples[index]!.slice(0, depth);
            const previous = prefixes.get(old);
            if (previous && key(previous) !== key(next)) throw unsupported();
            const previousKey = reversePrefixes.get(key(next));
            if (previousKey !== undefined && previousKey !== old) throw unsupported();
            reversePrefixes.set(key(next), old);
            prefixes.set(old, next);
          }
        }
        let previous: Item["fields"] = [];
        for (const [index, item] of items.entries()) {
          tick();
          if (item.type === "grand") { previous = []; continue; }
          const next = prefixes.get(key(item.fields));
          if (!next) throw unsupported();
          for (let depth = 0; depth < indices.length; depth++) {
            const row = name === "row" ? firstRow + index : firstRow - indices.length + depth;
            const column = name === "row" ? origin.column + depth : firstColumn + index;
            let value: CellValue = { kind: "blank" };
            if (depth < next.length) {
              value = next[depth]![1];
              if (item.type !== "data" && depth === next.length - 1) {
                const oldLabel = sheet.cells.find(cell => { tick(); return cell.row === row && cell.column === column; })?.value;
                const oldValue = item.fields[depth]![1];
                const label = oldValue.kind === "blank" ? "" : String(oldValue.value);
                if (oldLabel?.kind !== "string" || !oldLabel.value.startsWith(label)) throw unsupported();
                value = { kind: "string", value: (value.kind === "blank" ? "" : String(value.value)) + oldLabel.value.slice(label.length) };
              } else if (depth < indices.length - 1 && key(previous.slice(0, depth + 1)) === key(next.slice(0, depth + 1))) {
                value = { kind: "blank" };
              }
            }
            updates.set(`${row}:${column}`, value);
          }
          item.fields = next;
          previous = item.type === "data" ? next : [];
        }
      };
      refreshAxis(rows, "row");
      refreshAxis(columns, "col");
      for (const [r, row] of rows.entries()) {
        const matchingRows = [];
        for (const [index, values] of records.entries()) {
          tick();
          if ((index + 1) % 256 === 0) yield;
          if (matches(row, values)) matchingRows.push(values);
        }
        for (const [c, column] of columns.entries()) {
          tick();
          if (row.type === "blank" || column.type === "blank") {
            if (multiple) updates.set(`${firstRow + r}:${firstColumn + c}`, { kind: "blank" });
            continue;
          }
          let sum = 0, count = 0;
          for (const [index, values] of matchingRows.entries()) {
            tick();
            if ((index + 1) % 256 === 0) yield;
            if (!matches(column, values)) continue;
            count++;
            const value = values.get(dataFields[row.measure ?? 0]!);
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
      updates.delete(`${cell.row}:${cell.column}`);
      return value ? { ...cell, value } : cell;
    }).concat([...updates].map(([address, value]) => {
      const [row, column] = address.split(":").map(Number);
      return { row: row!, column: column!, value };
    })) } : sheet);
  }
  return { ...book, sheets };
}
