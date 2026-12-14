import { DocxStoryContent, docxStoryMargin, type DocxStoryCell } from "./docx-stories.js";

/** Both XML readers feed the same bounded grid; nested and merged cells fail. */
export class DocxStoryTable<Image = never> {
  cell: DocxStoryContent<Image> | undefined;
  private widths: number[] | undefined;
  private row: DocxStoryCell<Image>[] | undefined;
  private tableWidth = 0;
  private grid = false;
  private rows = 0;
  constructor(private readonly story: DocxStoryContent<Image>, private readonly width: number, private readonly height: number) {}

  open(name: string, width?: string, type?: string): boolean {
    if (name === "tbl") {
      if (this.widths) throw new Error("Unsupported nested DOCX header/footer table");
      this.story.finish();
      this.widths = []; this.tableWidth = 0; this.rows = 0;
    } else if (!["tblPr", "tblW", "tblGrid", "gridCol", "tr", "tc", "tcPr", "tcW"].includes(name)) return false;
    else if (!this.widths) throw new Error("Invalid DOCX header/footer table structure");
    else if (name === "tblW") {
      if (type !== "dxa" && type !== "auto") throw new Error("Unsupported DOCX header/footer table width");
      this.tableWidth = docxStoryMargin(width, 0);
      if (this.tableWidth > this.width) throw new Error("DOCX header/footer table exceeds page width");
    } else if (name === "tblGrid") {
      if (this.grid || this.widths.length || this.rows) throw new Error("Invalid DOCX header/footer table grid");
      this.grid = true;
    } else if (name === "gridCol") {
      const points = docxStoryMargin(width, 0);
      if (!this.grid || points < 11 || this.widths.reduce((sum, value) => sum + value, points) > this.width)
        throw new Error("Invalid DOCX header/footer table column width");
      this.widths.push(points);
    } else if (name === "tr") {
      if (this.row || this.grid || !this.widths.length || this.tableWidth && Math.abs(this.widths.reduce((sum, value) => sum + value, 0) - this.tableWidth) > 0.01)
        throw new Error("Unsupported DOCX header/footer table grid");
      this.row = [];
    } else if (name === "tc") {
      if (!this.row || this.cell || this.row.length >= this.widths.length) throw new Error("Invalid DOCX header/footer table cell");
      this.cell = new DocxStoryContent<Image>(this.widths[this.row.length]!, this.height);
    } else if (name === "tcW") {
      if (!this.cell || !this.row || type !== "dxa" || Math.abs(docxStoryMargin(width, 0) - this.widths[this.row.length]!) > 0.01)
        throw new Error("Unsupported DOCX header/footer table cell width");
    }
    return true;
  }

  close(name: string): void {
    if (name === "tblGrid") this.grid = false;
    else if (name === "tc") {
      if (!this.cell || !this.row || !this.widths) throw new Error("Invalid DOCX header/footer table cell");
      this.cell.finish();
      this.row.push({width: this.widths[this.row.length]!, parts: this.cell.parts});
      this.cell = undefined;
    } else if (name === "tr") {
      if (!this.row || this.cell || this.row.length !== this.widths?.length) throw new Error("Unsupported DOCX header/footer incomplete table row");
      this.story.addRow(this.row, this.rows > 0);
      this.row = undefined; this.rows++;
    } else if (name === "tbl") {
      if (!this.widths || this.row || !this.rows) throw new Error("Invalid DOCX header/footer empty table");
      this.widths = undefined;
    }
  }
}
