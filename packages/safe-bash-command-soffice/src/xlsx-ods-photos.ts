import type { CapabilityContext, Workbook, ImportedValue, UnsupportedRecord } from "@poe-code/spreadsheet-engine";
import { odfChildren, odfObject, odfAttributes, odfNamespaces } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { printWork } from "@poe-code/spreadsheet-engine/rendering/print/pagination";

/** Feed anchored pictures into the ODS writer's existing frame/resource records. */
export function xlsxPhotosToOds(book: Workbook, context: CapabilityContext): Workbook {
  const tick = printWork(context), resources: UnsupportedRecord[] = [], paths = new Map<string, string>();
  const drawing = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing";
  const main = "http://schemas.openxmlformats.org/drawingml/2006/main";
  const child = (value: ImportedValue | undefined, name: string, namespace = drawing) => odfChildren(value).find(value => {
    tick(); const node = odfObject(value); return node?.name === name && node.namespace === namespace;
  });
  function node(name: string, attributes: Record<string, string>, children: ImportedValue[] = []): ImportedValue {
    const [prefix, local] = name.split(":");
    return { name: local!, namespace: odfNamespaces[prefix!]!, children,
      attributes: Object.entries(attributes).map(([key, value]) => {
        const [prefix, name] = key.split(":");
        return { name: name!, namespace: odfNamespaces[prefix!]!, value };
      }) };
  }
  const source = "Gnumeric_OpenCalc:openoffice";
  const sheets = book.sheets.map(sheet => {
    const frames: UnsupportedRecord[] = [];
    for (const record of sheet.unsupportedRecords ?? []) {
      tick();
      if (record.kind !== "wsDr") continue;
      const converted = new Set<ImportedValue>();
      for (const anchor of odfChildren(record.data)) {
        tick();
        const picture = child(anchor, "pic");
        if (!picture) continue;
        if (odfObject(anchor)?.name !== "oneCellAnchor") throw new Error("Unsupported XLSX worksheet photo anchor for ODS");
        const from = child(anchor, "from"), extent = odfAttributes(child(anchor, "ext"));
        const number = (name: string) => Number(odfObject(child(from, name))?.text ?? NaN);
        const row = number("row"), column = number("col"), x = number("colOff"), y = number("rowOff");
        const width = Number(extent.cx), height = Number(extent.cy);
        if (![row, column, x, y, width, height].every(n => Number.isSafeInteger(n) && n >= 0)
          || row >= 1048576 || column >= 16384 || width === 0 || height === 0)
          throw new Error("Invalid XLSX worksheet photo dimensions");
        const fill = child(picture, "blipFill"), blip = child(fill, "blip", main);
        const properties = child(picture, "spPr"), transform = odfAttributes(child(properties, "xfrm", main));
        const crop = odfAttributes(child(fill, "srcRect", main));
        const geometry = child(properties, "prstGeom", main);
        if (Object.values(crop).some(value => Number(value) !== 0)
          || ["rot", "flipH", "flipV"].some(key => transform[key] !== undefined && !["0", "false"].includes(transform[key]!))
          || odfChildren(blip).length || child(fill, "tile", main)
          || Object.values(odfAttributes(child(child(fill, "stretch", main), "fillRect", main))).some(value => Number(value) !== 0)
          || geometry && odfAttributes(geometry).prst !== "rect"
          || odfChildren(properties).some(value => !["xfrm", "prstGeom"].includes(String(odfObject(value)?.name))))
          throw new Error("Unsupported XLSX worksheet photo transform for ODS");
        const namespaces = odfObject(odfObject(blip)?.attributeNamespaces);
        const id = Object.entries(odfAttributes(blip)).find(([key]) => key.slice(key.indexOf(":") + 1) === "embed"
          && namespaces?.[key] === "http://schemas.openxmlformats.org/officeDocument/2006/relationships")?.[1];
        const encoded = id && odfObject(odfObject(record.data)?.images)?.[id];
        if (typeof encoded !== "string") throw new Error("Missing XLSX worksheet photo resource");
        const key = record.source + ":" + id;
        let path = paths.get(key);
        if (!path) {
          tick(encoded.length);
          const bytes = atob(encoded);
          const extension = bytes.startsWith("\x89PNG\r\n\x1a\n") ? "png" : bytes.startsWith("\xff\xd8\xff") ? "jpg" : undefined;
          if (!extension) throw new Error("Unsupported XLSX worksheet photo format for ODS");
          path = `Pictures/xlsx-photo-${paths.size + 1}.${extension}`;
          let hex = "";
          for (let i = 0; i < bytes.length; i++) {
            if (i % 4096 === 0) tick();
            hex += bytes.charCodeAt(i).toString(16).padStart(2, "0");
          }
          resources.push({ source, kind: "embedded-resource", disposition: "retained", data: { path, encoding: "hex", bytes: hex } });
          paths.set(key, path);
        }
        const attributes = odfAttributes(child(child(picture, "nvPicPr"), "cNvPr"));
        frames.push({ source, kind: "frame", disposition: "retained", data: { row, column, xml: node("draw:frame", {
          "draw:name": attributes.name ?? "Picture", "svg:x": `${x / 914400}in`, "svg:y": `${y / 914400}in`,
          "svg:width": `${width / 914400}in`, "svg:height": `${height / 914400}in`
        }, [node("draw:image", { "xlink:href": path, "xlink:type": "simple", "xlink:show": "embed", "xlink:actuate": "onLoad" })]) } });
        converted.add(picture);
      }
      const pending = [record.data];
      while (pending.length) {
        tick(); const value = pending.pop(), object = odfObject(value);
        if (object?.name === "pic" && object.namespace === drawing && !converted.has(value!))
          throw new Error("Unsupported XLSX worksheet photo anchor for ODS");
        pending.push(...odfChildren(value));
      }
    }
    return frames.length ? { ...sheet, unsupportedRecords: [...sheet.unsupportedRecords ?? [], ...frames] } : sheet;
  });
  return resources.length ? { ...book, sheets, unsupportedRecords: [...book.unsupportedRecords ?? [], ...resources] } : book;
}
