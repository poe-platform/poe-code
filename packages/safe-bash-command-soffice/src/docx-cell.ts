import type {XmlElement} from "@poe-code/safe-fs/xml";

/** Keep paragraph order and nested row/column positions within the containing cell. */
export function* docxCellParagraphs(cell: XmlElement, left = 0, width = 1, top = 0): Generator<{paragraph: XmlElement; left: number; top: number}, number> {
  const start = top;
  for (const block of cell.children) {
    if (block.localName === "p") {
      yield {paragraph: block, left, top}; top += 20;
    } else if (block.localName === "tbl") {
      for (const row of block.children.filter(child => child.localName === "tr")) {
        const cells = row.children.filter(child => child.localName === "tc");
        let height = 20;
        for (const [column, cell] of cells.entries()) height = Math.max(height,
          yield* docxCellParagraphs(cell, left + width * column / cells.length, width / cells.length, top));
        top += height;
      }
    }
  }
  return top - start;
}
