import type {IntegerTable, PagedStorage} from "@poe-code/safe-fs/storage";
import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";
import type {SofficeSnapshot} from "./retained-input.js";
import type {DocxCellVertical} from "./docx-cell-vertical.js";
import {docxCellMargin} from "./docx-cell-lines.js";
import {docxExactRowHeight} from "./docx-row-height.js";
import {RetainedSpans} from "./retained-spans.js";

/** Paragraph positions within a cell, retained without collecting the cell's text. */
export async function retainDocxCell(xml: OfficeXml, cell: OfficeElement, storage: PagedStorage, signal: AbortSignal,
  margins: DocxCellVertical, alignments: IntegerTable | undefined, text: (element: OfficeElement, nested: boolean) => Promise<SofficeSnapshot & {styles?: SofficeSnapshot; trim?: number}>, indents?: IntegerTable, omitParagraphs?: IntegerTable): Promise<SofficeSnapshot | undefined> {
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
  const attribute = async (element: OfficeElement, name: string) => {
    const range = await xml.attribute(element, name);
    if (!range) return undefined;
    if (range.length > 64) throw new Error("Invalid DOCX nested cell property");
    let value = "";
    for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
    return value;
  };
  // Structural records share the existing bounded allocation and record size.
  // Negative text lengths distinguish them from real paragraph records.
  const boundary = async (kind: number, first = 0, second = 0) => {
    const bytes = new Uint8Array(96), view = new DataView(bytes.buffer);
    view.setFloat64(0, first); view.setFloat64(8, second); view.setFloat64(24, -kind);
    await records.add({position: await storage.append(bytes), size: bytes.length});
  };
  const visit = async (cell: OfficeElement, left: number, width: number): Promise<void> => {
    for await (const block of xml.elements(cell.open + 1, cell.end, ["p", "tbl"], true)) {
      signal.throwIfAborted();
      if (await xml.name(block.name) === "p") {
        const span = await text(block, nested);
        if (await omitParagraphs?.get(BigInt(block.first))) continue;
        const bytes = new Uint8Array(96), view = new DataView(bytes.buffer);
        const indentPosition = await indents?.get(BigInt(block.first));
        const indentBytes = indentPosition === undefined ? undefined : await storage.read(Number(indentPosition), 24);
        const indent = indentBytes ? new DataView(indentBytes.buffer, indentBytes.byteOffset, 24) : undefined;
        [left, 0, span.position, span.size, span.styles?.position ?? 0, span.styles?.size ?? 0, span.trim ?? 0, nested ? -width : width, Number(await alignments?.get(BigInt(block.first)) ?? 0n), margins.left! + (indent?.getFloat64(0) ?? 0), margins.right! + (indent?.getFloat64(16) ?? 0), indent?.getFloat64(8) ?? 0].forEach((value, index) => view.setFloat64(index * 8, value));
        const position = storage.allocate(bytes.length);
        await storage.write(position, bytes); await records.add({position, size: bytes.length});
      } else {
        let paddingTop = 0, paddingBottom = 0;
        for await (const properties of xml.elements(block.open + 1, block.end, ["tblPr", "tr"], true)) {
          if (await xml.name(properties.name) !== "tblPr") break;
          for await (const margins of xml.elements(properties.open + 1, properties.end, ["tblCellMar"], true))
            for await (const edge of xml.elements(margins.open + 1, margins.end, ["top", "bottom"], true)) {
              const value = docxCellMargin(await attribute(edge, "w"), 0);
              if (await xml.name(edge.name) === "top") paddingTop = value; else paddingBottom = value;
            }
        }
        for await (const row of xml.elements(block.open + 1, block.end, ["tr"])) {
          let minimum = 0, exact = false;
          for await (const properties of xml.elements(row.open + 1, row.end, ["trPr", "tc"], true)) {
            if (await xml.name(properties.name) !== "trPr") break;
            for await (const height of xml.elements(properties.open + 1, properties.end, ["trHeight"], true)) {
              minimum = docxExactRowHeight(await attribute(height, "val"), "exact")! / 20;
              exact = await attribute(height, "hRule") === "exact";
            }
          }
          await boundary(1, minimum, Number(exact));
          let columns = 0;
          for await (const cell of xml.elements(row.open + 1, row.end, ["tc"])) { signal.throwIfAborted(); if (cell) columns++; }
          let column = 0;
          for await (const cell of xml.elements(row.open + 1, row.end, ["tc"])) {
            let top = paddingTop, bottom = paddingBottom;
            for await (const properties of xml.elements(cell.open + 1, cell.end, ["tcPr", "p", "tbl"], true)) {
              if (await xml.name(properties.name) !== "tcPr") break;
              for await (const margins of xml.elements(properties.open + 1, properties.end, ["tcMar"], true))
                for await (const edge of xml.elements(margins.open + 1, margins.end, ["top", "bottom"], true)) {
                  const value = docxCellMargin(await attribute(edge, "w"), 0);
                  if (await xml.name(edge.name) === "top") top = value; else bottom = value;
                }
            }
            await boundary(2, top, bottom);
            await visit(cell, left + width * column / columns, width / columns);
            await boundary(3);
            column++;
          }
          await boundary(4);
        }
      }
    }
  };
  await visit(cell, 0, 1);
  return records.count ? records.finish() : undefined;
}
