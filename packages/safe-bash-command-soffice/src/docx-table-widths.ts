/** Word tables have at most 63 columns. Keep their small geometry separate
 * from the potentially unbounded cell text retained in caller storage. */
export class DocxTableWidths {
  private readonly grid: number[] = [];
  private readonly cells: (number | undefined)[] = [];
  private cell: number | undefined;
  private readonly spans: number[] = [];
  private readonly boundaries: (number | undefined)[] = [0];
  private preferred: (number | undefined)[] | undefined;
  private columns: number | undefined;
  private merged = false;
  private total: number | undefined;
  private relative = false;
  private fixed = false;

  add(name: string, value?: string, type?: string): void {
    if (name === "tblLayout") {
      this.fixed = type === "fixed";
      return;
    }
    if (name === "tcW" && this.columns !== undefined && (!this.merged || this.grid.length)) return;
    if (name === "tblW" && type !== "dxa" && type !== "pct") return;
    if (name === "tcW" && (type !== "dxa" || value === "0")) {
      this.cell = 0;
      return;
    }
    const width = Number(value);
    if (!value || value.length > 16 || [...value].some(c => c < "0" || c > "9") || !Number.isSafeInteger(width) || width <= 0)
      throw new Error("Invalid DOCX fixed table width");
    if (name === "tblW") {
      this.relative = type === "pct";
      this.total = this.relative ? Math.min(width, 5000) / 5000 : width / 20;
    } else if (name === "tcW") {
      this.cell = width / 20;
    } else {
      if (this.grid.length === 63) throw new Error("Unsupported DOCX fixed table: more than 63 columns");
      this.grid.push(width / 20);
    }
  }

  endCell(span: number): void {
    if (this.spans.length === 63) throw new Error("Unsupported DOCX fixed table: more than 63 columns");
    this.spans.push(span);
    this.cells.push(this.cell);
    this.cell = undefined;
  }

  endRow(): void {
    const columns = this.spans.reduce((sum, span) => sum + span, 0);
    if (columns > 63 || this.columns !== undefined && columns !== this.columns && (this.grid.length > 0 || this.preferred?.some(width => width !== undefined && width > 0) || this.total !== undefined))
      throw new Error("Unsupported DOCX fixed table grid");
    if (this.columns === undefined) {
      this.columns = columns;
      this.merged = this.spans.some(span => span > 1);
      this.preferred = this.cells.slice();
    }
    // Retain only known separators, not rows or cell text. Later rows fill
    // the internal boundaries of first-row spans without replacing its ratios.
    if (this.merged && !this.grid.length && this.cells.every(width => width !== undefined && width > 0)) {
      const total = this.cells.reduce<number>((sum, width) => sum + (width ?? 0), 0);
      let column = 0, width = 0;
      for (let index = 0; index < this.spans.length; index++) {
        column += this.spans[index]!;
        width += this.cells[index]!;
        this.boundaries[column] ??= width / total;
      }
    }
    this.cells.length = 0;
    this.spans.length = 0;
  }

  finish(columns: number, availableWidth: number): number[] | undefined {
    const preferred = this.preferred ?? this.cells;
    const total = this.relative ? this.total! * availableWidth : this.total;
    if (!this.grid.length && !preferred.length && !total) return undefined;
    if (columns < 1 || columns > 63) throw new Error("Unsupported DOCX fixed table grid");
    let widths: number[];
    if (this.grid.length) widths = this.grid;
    else if (preferred.every((width): width is number => width !== undefined && width > 0)) widths = preferred;
    else {
      const sum = preferred.reduce<number>((sum, width) => sum + (width ?? 0), 0);
      if (!sum && !total) return undefined;
      // An omitted tcW contributes no preferred total; an explicit automatic
      // or zero width, or fixed layout, asks for the containing width.
      // Both retain their slots.
      return Array<number>(columns).fill((total ?? (this.fixed || preferred.includes(0) ? availableWidth : sum)) / columns);
    }
    if (!this.grid.length && this.merged && (widths.length || this.boundaries.length > 1)) {
      widths = Array.from({length: columns}, (_, column) => {
        const left = this.boundaries[column], right = this.boundaries[column + 1];
        if (left === undefined || right === undefined || right <= left)
          throw new Error("Unsupported DOCX fixed table grid");
        return right - left;
      });
    }
    if (!widths.length && !total) return undefined;
    if (widths.length && widths.length !== columns)
      throw new Error("Unsupported DOCX fixed table grid");
    if (!widths.length) {
      return Array<number>(columns).fill(total! / columns);
    }
    const sum = widths.reduce((sum, width) => sum + width, 0);
    return widths.map(width => width * (total ?? (this.grid.length ? sum : availableWidth)) / sum);
  }
}
