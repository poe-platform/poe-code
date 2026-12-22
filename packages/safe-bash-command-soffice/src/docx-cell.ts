import type {XmlElement} from "@poe-code/safe-fs/xml";
import {docxCellMargin} from "./docx-cell-lines.js";
import {docxExactRowHeight} from "./docx-row-height.js";

export type DocxCellBoundary = {kind: "row"; height: number; exact: boolean}
  | {kind: "cell"; top: number; bottom: number} | {kind: "endCell" | "endRow"};

/** Retain only the open rows while measured paragraphs advance each cell. */
export class DocxCellRows {
  top = 0;
  after = 0;
  height = 0;
  private readonly rows: {top: number; height: number; minimum: number; exact: boolean; bottom: number; parentHeight: number}[] = [];
  boundary(value: DocxCellBoundary): void {
    if (value.kind === "row") {
      this.rows.push({top: this.top + this.after, height: 0, minimum: value.height, exact: value.exact, bottom: 0, parentHeight: this.height});
    } else if (value.kind === "cell") {
      const row = this.rows.at(-1)!;
      this.top = row.top + value.top; this.height = this.top; this.after = 0; row.bottom = value.bottom;
    } else if (value.kind === "endCell") {
      const row = this.rows.at(-1)!;
      row.height = Math.max(row.height, this.height + row.bottom - row.top);
    } else {
      const row = this.rows.pop()!;
      this.top = row.top + (row.exact ? row.minimum : Math.max(row.minimum, row.height));
      this.height = Math.max(row.parentHeight, this.top); this.after = 0;
    }
  }
}

/** Keep paragraph order and normalized nested columns; heights are measured later. */
export function* docxCellParagraphs(cell: XmlElement, left = 0, width = 1): Generator<{paragraph?: XmlElement; left: number; width: number; top: number; boundary?: DocxCellBoundary}> {
  const top = 0;
  const attribute = (element: XmlElement | undefined, name: string) => element?.attributes.find(item => item.localName === name)?.value;
  for (const block of cell.children) {
    if (block.localName === "p") {
      yield {paragraph: block, left, width, top};
    } else if (block.localName === "tbl") {
      const margins = block.children.find(child => child.localName === "tblPr")?.children.find(child => child.localName === "tblCellMar");
      for (const row of block.children.filter(child => child.localName === "tr")) {
        const height = row.children.find(child => child.localName === "trPr")?.children.find(child => child.localName === "trHeight");
        yield {left, width, top, boundary: {kind: "row", height: (height ? docxExactRowHeight(attribute(height, "val"), "exact")! : 0) / 20, exact: attribute(height, "hRule") === "exact"}};
        const cells = row.children.filter(child => child.localName === "tc");
        for (const [column, cell] of cells.entries()) {
          const own = cell.children.find(child => child.localName === "tcPr")?.children.find(child => child.localName === "tcMar");
          const edge = (side: string) => docxCellMargin(attribute(own?.children.find(child => child.localName === side) ?? margins?.children.find(child => child.localName === side), "w"), 0);
          yield {left, width, top, boundary: {kind: "cell", top: edge("top"), bottom: edge("bottom")}};
          yield* docxCellParagraphs(cell, left + width * column / cells.length, width / cells.length);
          yield {left, width, top, boundary: {kind: "endCell"}};
        }
        yield {left, width, top, boundary: {kind: "endRow"}};
      }
    }
  }
}
