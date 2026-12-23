import {IntegerTable, type PagedStorage} from "@poe-code/safe-fs/storage";
import {DocxTableWidths} from "./docx-table-widths.js";
import {docxTableBorder, docxTableEdges, type DocxTableBorders} from "./docx-table-borders.js";
import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";
import type {SofficeSnapshot} from "./retained-input.js";
import {RetainedSpans} from "./retained-spans.js";

export interface DocxNoteTable {widths: number[]; borders: DocxTableBorders; rows: number}

/** Note text keeps its existing paragraph/style stream. Store structural boundaries
 * in paged storage too, so neither rows nor cell text accumulate in memory. */
export async function retainDocxNoteTables(xml: OfficeXml, note: OfficeElement, storage: PagedStorage, signal: AbortSignal, handled: IntegerTable, availableWidth: number): Promise<SofficeSnapshot> {
  const events = new RetainedSpans(storage, signal);
  let paragraph = 0;
  async function* children(parent: OfficeElement) {
    for (let index = parent.open + 1; index < parent.end; index++) {
      const token = await xml.token(index);
      if (token.kind !== "start-name") continue;
      const name = await xml.name(token.range);
      const element = (await xml.elements(index, parent.end, [name], true).next()).value!;
      yield {name, element}; index = element.end;
    }
  }
  const value = async (element: OfficeElement, name: string) => {
    const range = await xml.attribute(element, name);
    if (!range) return undefined;
    if (range.length > 64) throw new Error("Invalid DOCX footnote table property");
    let text = "";
    for await (const bytes of xml.xml.value(range, true)) text += new TextDecoder().decode(bytes);
    return text;
  };
  const event = async (kind: number, table?: DocxNoteTable) => {
    // Fixed records: paragraph, boundary (table/row/cell opens, then
    // cell/row/table closes), and the optional bounded table descriptor span.
    const bytes = new Uint8Array(32), view = new DataView(bytes.buffer);
    view.setFloat64(0, paragraph); view.setFloat64(8, kind);
    if (table) {
      const data = new TextEncoder().encode(JSON.stringify(table));
      view.setFloat64(16, await storage.append(data)); view.setFloat64(24, data.length);
    }
    await events.add({position: await storage.append(bytes), size: bytes.length});
  };
  for await (const {name, element: table} of children(note)) {
    if (name === "p") {paragraph++; continue;}
    if (name !== "tbl") continue; // The note reader validates other content.
    const geometry = new DocxTableWidths(), borders: DocxTableBorders = {};
    let rows = 0, columns = 0;
    for await (const {name, element} of children(table)) {
      if (name === "tblPr") {
        for await (const {name, element: property} of children(element)) {
          if (name === "tblW" || name === "tblLayout") geometry.add(name, await value(property, "w"), await value(property, "type"));
          else if (name === "tblBorders") {
            for await (const {name, element: edge} of children(property)) {
              const side = docxTableEdges.find(side => side === name);
              if (!side) throw new Error(`Unsupported DOCX footnote table border: ${name}`);
              borders[side] = docxTableBorder(await value(edge, "val"), await value(edge, "sz"), await value(edge, "color"));
            }
          } else throw new Error(`Unsupported DOCX footnote table property: ${name}`);
        }
        await handled.set(BigInt(element.first), BigInt(element.end));
      } else if (name === "tblGrid") {
        for await (const {name, element: column} of children(element)) {
          if (name !== "gridCol") throw new Error(`Unsupported DOCX footnote table grid: ${name}`);
          geometry.add(name, await value(column, "w"));
        }
        await handled.set(BigInt(element.first), BigInt(element.end));
      } else if (name === "tr") {
        let cells = 0;
        for await (const {name, element: cell} of children(element)) {
          if (name !== "tc") throw new Error(`Unsupported DOCX footnote table row: ${name}`);
          let paragraphs = 0;
          for await (const {name, element: content} of children(cell)) {
            if (name === "p") {paragraphs++; continue;}
            if (name !== "tcPr") throw new Error(`Unsupported DOCX footnote table cell: ${name}`);
            for await (const {name, element: property} of children(content)) {
              if (name !== "tcW") throw new Error(`Unsupported DOCX footnote table cell property: ${name}`);
              geometry.add(name, await value(property, "w"), await value(property, "type"));
            }
            await handled.set(BigInt(content.first), BigInt(content.end));
          }
          if (!paragraphs) throw new Error("Invalid DOCX footnote table cell: missing paragraph");
          geometry.endCell(1); cells++;
        }
        if (!cells || rows && cells !== columns) throw new Error("Unsupported DOCX footnote table grid");
        geometry.endRow(); columns = cells; rows++;
      } else throw new Error(`Unsupported DOCX footnote table content: ${name}`);
    }
    if (!rows) throw new Error("Invalid DOCX footnote table: missing rows");
    const widths = geometry.finish(columns, availableWidth) ?? Array<number>(columns).fill(availableWidth / columns);
    await event(0, {widths, borders, rows});
    await handled.set(BigInt(table.first), BigInt(table.open));
    for await (const row of xml.elements(table.open + 1, table.end, ["tr"])) {
      await event(1); await handled.set(BigInt(row.first), BigInt(row.open));
      for await (const cell of xml.elements(row.open + 1, row.end, ["tc"])) {
        await event(2); await handled.set(BigInt(cell.first), BigInt(cell.open));
        for await (const ignored of xml.elements(cell.open + 1, cell.end, ["p"], true)) paragraph++;
        await event(3);
      }
      await event(4);
    }
    await event(5);
  }
  return events.finish();
}
