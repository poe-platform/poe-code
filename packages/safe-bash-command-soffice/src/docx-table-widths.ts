/** Word tables have at most 63 columns. Keep their small geometry separate
 * from the potentially unbounded cell text retained in caller storage. */
export class DocxTableWidths {
  private readonly grid: number[] = [];
  private readonly cells: number[] = [];
  private total: number | undefined;
  private relative = false;

  add(name: string, value?: string, type?: string): void {
    if (name === "tblW" && type !== "dxa" && type !== "pct" || name === "tcW" && (type !== "dxa" || value === "0")) return;
    const width = Number(value);
    if (!value || value.length > 16 || [...value].some(c => c < "0" || c > "9") || !Number.isSafeInteger(width) || width <= 0)
      throw new Error("Invalid DOCX fixed table width");
    if (name === "tblW") {
      this.relative = type === "pct";
      this.total = this.relative ? Math.min(width, 5000) / 5000 : width / 20;
    } else {
      const widths = name === "gridCol" ? this.grid : this.cells;
      if (widths.length === 63) throw new Error("Unsupported DOCX fixed table: more than 63 columns");
      widths.push(width / 20);
    }
  }

  finish(columns: number, availableWidth: number): number[] | undefined {
    const widths = this.grid.length ? this.grid : this.cells;
    const total = this.relative ? this.total! * availableWidth : this.total;
    if (!widths.length && !total) return undefined;
    if (columns < 1 || columns > 63 || widths.length && widths.length !== columns)
      throw new Error("Unsupported DOCX fixed table grid");
    if (!widths.length) {
      return Array<number>(columns).fill(total! / columns);
    }
    const sum = widths.reduce((sum, width) => sum + width, 0);
    return widths.map(width => width * (total ?? (this.grid.length ? sum : availableWidth)) / sum);
  }
}
