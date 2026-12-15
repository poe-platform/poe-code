import { formatA1, parseA1, MAX_SHEET_SIZE, type ImportedValue, type Sheet, type Workbook } from "@poe-code/spreadsheet-ast";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { odfAttributes, odfChildren, odfNamespaces, odfObject } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";

function named(parent: ImportedValue | undefined, kind: string, name?: string): ImportedValue | undefined {
  return odfChildren(parent).find(value => {
    const node = odfObject(value);
    return node !== undefined && node.namespace === odfNamespaces.config && node.name === kind &&
      (name === undefined || odfAttributes(node, odfNamespaces.config).name === name);
  });
}

export function readOdfViews(settings: ImportedValue | undefined, charge: (amount?: number) => void) {
  const officeSettings = odfChildren(settings).find(value => odfObject(value)?.name === "settings" && odfObject(value)?.namespace === odfNamespaces.office);
  const views = named(named(officeSettings, "config-item-set", "ooo:view-settings"), "config-item-map-indexed", "Views");
  const first = named(views, "config-item-map-entry"), tables = named(first, "config-item-map-named", "Tables");
  const result = new Map<string, Pick<Sheet, "view" | "unsupportedRecords">>();
  for (const table of odfChildren(tables)) {
    charge();
    const name = odfAttributes(table, odfNamespaces.config).name;
    if (name === undefined || odfObject(table)?.namespace !== odfNamespaces.config || odfObject(table)?.name !== "config-item-map-entry") continue;
    const values: Record<string, string> = {};
    for (const parent of [first, table]) for (const value of odfChildren(parent)) {
      charge(); const node = odfObject(value), key = odfAttributes(value, odfNamespaces.config).name;
      if (node !== undefined && node.namespace === odfNamespaces.config && node.name === "config-item" && key !== undefined && typeof node.text === "string") values[key] = node.text.trim();
    }
    const zoom = Number(values.ZoomValue), grid = values.ShowGrid;
    const coordinate = (key: string, maximum: number, fallback = 0) => {
      const value = values[key] === undefined ? fallback : Number(values[key]);
      return Number.isSafeInteger(value) && value >= 0 && value < maximum ? value : fallback;
    };
    const x = values.HorizontalSplitMode === "2" ? coordinate("HorizontalSplitPosition", MAX_SHEET_SIZE.columns) : 0;
    const y = values.VerticalSplitMode === "2" ? coordinate("VerticalSplitPosition", MAX_SHEET_SIZE.rows) : 0;
    const left = coordinate("PositionLeft", MAX_SHEET_SIZE.columns - x), top = coordinate("PositionTop", MAX_SHEET_SIZE.rows - y);
    const right = x ? coordinate("PositionRight", MAX_SHEET_SIZE.columns, left + x) : left;
    const bottom = y ? coordinate("PositionBottom", MAX_SHEET_SIZE.rows, top + y) : top;
    result.set(name, { view: {
      ...(Number.isFinite(zoom) && zoom > 0 ? { zoom: zoom / 100 } : {}),
      ...(["true", "false", "1", "0"].includes(grid ?? "") ? { gnumeric: { HideGrid: grid === "true" || grid === "1" ? "0" : "1" } } : {})
    }, ...(x || y ? { unsupportedRecords: [{ source: "Gnumeric_XmlIO:sax", kind: "SheetLayout", disposition: "retained",
      data: { name: "SheetLayout", namespace: "http://www.gnumeric.org/v10.dtd", attributes: { TopLeft: formatA1(bottom, right) },
        children: [{ name: "FreezePanes", namespace: "http://www.gnumeric.org/v10.dtd", attributes: {
          FrozenTopLeft: formatA1(top, left), UnfrozenTopLeft: formatA1(top + y, left + x) }, children: [], text: "" }], text: "" }
    }] } : {}) });
  }
  return result;
}

export function writeOdfSettings(book: Workbook, extended: boolean, charge: (amount?: number) => void): ImportedValue {
  function node(kind: string, name: string | undefined, children: readonly ImportedValue[] = [], text = "", type?: string): ImportedValue {
    charge();
    return { name: kind, namespace: odfNamespaces.config!, text, children, attributes: [
      ...(name === undefined ? [] : [{ name: "name", namespace: odfNamespaces.config!, value: name }]),
      ...(type === undefined ? [] : [{ name: "type", namespace: odfNamespaces.config!, value: type }])
    ] };
  }
  const item = (name: string, value: string | number | boolean, type: string) => node("config-item", name, [], String(value), type);
  const retained = odfObject(book.unsupportedRecords?.find(record => record.source === "Gnumeric_OpenCalc:openoffice" && record.kind === "document-settings")?.data)?.xml;
  const original = odfChildren(retained).find(value => odfObject(value)?.namespace === odfNamespaces.office && odfObject(value)?.name === "settings");
  const views = named(named(original, "config-item-set", "ooo:view-settings"), "config-item-map-indexed", "Views");
  const tables = named(named(views, "config-item-map-entry"), "config-item-map-named", "Tables");
  const active = book.sheets.find(sheet => sheet.id === book.activeSheet)?.name ?? book.sheets[0]!.name;
  const updates: ImportedValue = { name: "settings", namespace: odfNamespaces.office!, attributes: [], children: [
    node("config-item-set", "gnm:settings", [item("gnm:has_foreign", extended, "boolean"), item("gnm:active-sheet", active, "string")]),
    node("config-item-set", "ooo:view-settings", [node("config-item-map-indexed", "Views", [node("config-item-map-entry", undefined, [
      item("ActiveTable", active, "string"),
      node("config-item-map-named", "Tables", book.sheets.map(sheet => {
        charge();
        const layout = metadataNode(sheet.unsupportedRecords?.find(record => record.kind === "SheetLayout")?.data, charge);
        const freeze = layout?.children.find(child => child.name === "FreezePanes");
        const scroll = parseA1(layout?.attributes.TopLeft ?? "A1");
        const origin = freeze ? parseA1(freeze.attributes.FrozenTopLeft ?? "A1") : scroll;
        const end = freeze ? parseA1(freeze.attributes.UnfrozenTopLeft ?? "A1") : origin;
        const values = [item("ZoomValue", Math.round((typeof sheet.view?.zoom === "number" ? sheet.view.zoom : 1) * 100), "int"),
          item("ShowGrid", !Number(odfObject(sheet.view?.gnumeric)?.HideGrid ?? 0), "boolean")];
        const previous = named(tables, "config-item-map-entry", sheet.name);
        for (const [axis, size, first, last, position, firstName, lastName] of [
          ["Horizontal", end.column - origin.column, origin.column, end.column, scroll.column, "PositionLeft", "PositionRight"],
          ["Vertical", end.row - origin.row, origin.row, end.row, scroll.row, "PositionTop", "PositionBottom"]
        ] as const) {
          // Pixel split windows are unrelated to frozen panes; retain them unchanged.
          if (!layout && odfObject(named(previous, "config-item", axis + "SplitMode"))?.text === "1") continue;
          // Gnumeric requires both axes in freeze mode, including a zero-width pane.
          values.push(item(axis + "SplitMode", freeze ? 2 : 0, "short"), item(axis + "SplitPosition", Math.max(0, size), "int"),
            item(firstName, first, "int"), item(lastName, size > 0 ? Math.max(last, position) : position, "int"));
        }
        return node("config-item-map-entry", sheet.name, values);
      }))
    ])])])
  ], text: "" };
  // Merge only the mapped items. Other settings and extension values remain in place.
  function merge(previous: ImportedValue | undefined, update: ImportedValue): ImportedValue {
    charge();
    const old = odfObject(previous), next = odfObject(update)!;
    if (!old) return update;
    const attributes = [...(Array.isArray(old.attributes) ? old.attributes : [])];
    for (const attribute of Array.isArray(next.attributes) ? next.attributes : []) {
      const value = odfObject(attribute)!;
      const index = attributes.findIndex(a => odfObject(a)?.name === value.name && odfObject(a)?.namespace === value.namespace);
      if (index < 0) attributes.push(attribute); else attributes[index] = attribute;
    }
    if (next.name === "config-item") return { ...old, ...next, attributes };
    const children = [...odfChildren(old)];
    for (const child of odfChildren(next)) {
      const value = odfObject(child)!, name = odfAttributes(child, odfNamespaces.config).name;
      const index = children.findIndex(candidate => {
        charge(); const node = odfObject(candidate);
        return node !== undefined && node.name === value.name && node.namespace === value.namespace && odfAttributes(node, odfNamespaces.config).name === name;
      });
      if (index < 0) children.push(child); else children[index] = merge(children[index], child);
    }
    return { ...old, attributes, children, content: children.map((_, index) => ({ kind: "element", index })) };
  }
  const children = [...odfChildren(retained)], index = children.indexOf(original!);
  if (index < 0) children.push(updates); else children[index] = merge(original, updates);
  return { ...odfObject(retained), children, content: children.map((_, index) => ({ kind: "element", index })) };
}
