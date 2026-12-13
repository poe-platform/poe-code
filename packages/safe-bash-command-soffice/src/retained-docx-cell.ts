import type {IntegerTable, PagedStorage} from "@poe-code/safe-fs/storage";
import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";
import type {SofficeSnapshot} from "./retained-input.js";
import type {DocxCellVertical} from "./docx-cell-vertical.js";
import {RetainedSpans} from "./retained-spans.js";

/** Paragraph positions within a cell, retained without collecting the cell's text. */
export async function retainDocxCell(xml: OfficeXml, cell: OfficeElement, storage: PagedStorage, signal: AbortSignal,
  margins: DocxCellVertical, alignments: IntegerTable | undefined, text: (element: OfficeElement) => Promise<SofficeSnapshot & {styles?: SofficeSnapshot; trim?: number}>, indents?: IntegerTable, omitParagraphs?: IntegerTable): Promise<SofficeSnapshot | undefined> {
  let nested = false;
  for await (const table of xml.elements(cell.open + 1, cell.end, ["tbl"])) { nested = !!table; break; }
  if (!nested) for await (const special of xml.elements(cell.open + 1, cell.end, ["drawing", "textDirection"], true)) {
    if (await xml.name(special.name) === "textDirection") {
      const value = await xml.attribute(special, "val");
      let direction = "";
      if (value && value.length <= 64) for await (const bytes of xml.xml.value(value, true)) direction += new TextDecoder().decode(bytes);
      if (direction === "lrTb" || direction === "lrTbV") continue;
    }
    return undefined;
  }
  const records = new RetainedSpans(storage, signal);
  const visit = async (cell: OfficeElement, left: number, width: number, top: number): Promise<number> => {
    const start = top;
    for await (const block of xml.elements(cell.open + 1, cell.end, ["p", "tbl"], true)) {
      signal.throwIfAborted();
      if (await xml.name(block.name) === "p") {
        const span = await text(block);
        if (await omitParagraphs?.get(BigInt(block.first))) continue;
        const bytes = new Uint8Array(96), view = new DataView(bytes.buffer);
        const indentPosition = await indents?.get(BigInt(block.first));
        const indentBytes = indentPosition === undefined ? undefined : await storage.read(Number(indentPosition), 24);
        const indent = indentBytes ? new DataView(indentBytes.buffer, indentBytes.byteOffset, 24) : undefined;
        [left, top, span.position, span.size, span.styles?.position ?? 0, span.styles?.size ?? 0, span.trim ?? 0, nested ? 0 : width, Number(await alignments?.get(BigInt(block.first)) ?? 0n), margins.left! + (indent?.getFloat64(0) ?? 0), margins.right! + (indent?.getFloat64(16) ?? 0), indent?.getFloat64(8) ?? 0].forEach((value, index) => view.setFloat64(index * 8, value));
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
  return records.count ? records.finish() : undefined;
}
