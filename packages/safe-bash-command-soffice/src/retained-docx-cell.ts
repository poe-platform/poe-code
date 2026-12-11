import {docxCellMargin} from "./docx-cell-lines.js";
import type {IntegerTable, PagedStorage} from "@poe-code/safe-fs/storage";
import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";
import type {SofficeSnapshot} from "./retained-input.js";
import {RetainedSpans} from "./retained-spans.js";

/** Paragraph positions within a cell, retained without collecting the cell's text. */
export async function retainDocxCell(xml: OfficeXml, cell: OfficeElement, storage: PagedStorage, signal: AbortSignal,
  table: OfficeElement, alignments: IntegerTable | undefined, text: (element: OfficeElement) => Promise<SofficeSnapshot & {styles?: SofficeSnapshot; trim?: number}>): Promise<SofficeSnapshot | undefined> {
  let nested = false;
  for await (const table of xml.elements(cell.open + 1, cell.end, ["tbl"])) { nested = !!table; break; }
  if (!nested) for await (const special of xml.elements(cell.open + 1, cell.end, ["drawing", "textDirection"], true)) { if (special) return undefined; }
  let layout = nested;
  for await (const paragraph of xml.elements(cell.open + 1, cell.end, ["p"], true)) {
    if (await alignments?.get(BigInt(paragraph.first))) {layout = true; break;}
  }
  for await (const property of xml.elements(cell.open + 1, cell.end, ["jc", "pStyle"], true)) {if (property) {layout = true; break;}}
  const margins = [6, 6];
  for (const [owner, container, name] of [[table, "tblPr", "tblCellMar"], [cell, "tcPr", "tcMar"]] as const) {
    for await (const properties of xml.elements(owner.open + 1, owner.end, [container, container === "tblPr" ? "tr" : "p", "tbl"], true)) {
      if (await xml.name(properties.name) !== container) break;
      for await (const margin of xml.elements(properties.open + 1, properties.end, [name], true))
        for await (const edge of xml.elements(margin.open + 1, margin.end, ["left", "right", "start", "end"], true)) {
          layout = true;
          const range = await xml.attribute(edge, "w");
          if (!range) continue;
          if (range.length > 64) throw new Error("Invalid DOCX cell margin");
          let value = "";
          for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
          const name = await xml.name(edge.name), index = name === "left" || name === "start" ? 0 : 1;
          margins[index] = docxCellMargin(value, margins[index]!);
        }
    }
  }
  if (!layout) return undefined;
  const records = new RetainedSpans(storage, signal);
  const visit = async (cell: OfficeElement, left: number, width: number, top: number): Promise<number> => {
    const start = top;
    for await (const block of xml.elements(cell.open + 1, cell.end, ["p", "tbl"], true)) {
      signal.throwIfAborted();
      if (await xml.name(block.name) === "p") {
        const span = await text(block), bytes = new Uint8Array(88), view = new DataView(bytes.buffer);
        [left, top, span.position, span.size, span.styles?.position ?? 0, span.styles?.size ?? 0, span.trim ?? 0, nested ? 0 : width, Number(await alignments?.get(BigInt(block.first)) ?? 0n), margins[0]!, margins[1]!].forEach((value, index) => view.setFloat64(index * 8, value));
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
