import type {PagedStorage} from "@poe-code/safe-fs/storage";
import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";
import type {SofficeSnapshot} from "./retained-input.js";
import {RetainedSpans} from "./retained-spans.js";

/** Paragraph positions within a cell, retained without collecting the cell's text. */
export async function retainDocxCell(xml: OfficeXml, cell: OfficeElement, storage: PagedStorage, signal: AbortSignal,
  text: (element: OfficeElement) => Promise<SofficeSnapshot & {styles?: SofficeSnapshot; trim?: number}>): Promise<SofficeSnapshot | undefined> {
  let nested = false;
  for await (const table of xml.elements(cell.open + 1, cell.end, ["tbl"])) { nested = !!table; break; }
  if (!nested) return undefined;
  const records = new RetainedSpans(storage, signal);
  const visit = async (cell: OfficeElement, left: number, width: number, top: number): Promise<number> => {
    const start = top;
    for await (const block of xml.elements(cell.open + 1, cell.end, ["p", "tbl"], true)) {
      signal.throwIfAborted();
      if (await xml.name(block.name) === "p") {
        const span = await text(block), bytes = new Uint8Array(56), view = new DataView(bytes.buffer);
        [left, top, span.position, span.size, span.styles?.position ?? 0, span.styles?.size ?? 0, span.trim ?? 0].forEach((value, index) => view.setFloat64(index * 8, value));
        const position = storage.allocate(bytes.length);
        await storage.write(position, bytes); await records.add({position, size: bytes.length});
        top += 20;
      } else {
        for await (const row of xml.elements(block.open + 1, block.end, ["tr"])) {
          let columns = 0;
          for await (const cell of xml.elements(row.open + 1, row.end, ["tc"])) { signal.throwIfAborted(); if (cell) columns++; }
          let column = 0, height = 20;
          for await (const cell of xml.elements(row.open + 1, row.end, ["tc"])) {
            height = Math.max(height, await visit(cell, left + width * column / columns, width / columns, top));
            column++;
          }
          top += height;
        }
      }
    }
    return top - start;
  };
  await visit(cell, 0, 1, 0);
  return records.finish();
}
