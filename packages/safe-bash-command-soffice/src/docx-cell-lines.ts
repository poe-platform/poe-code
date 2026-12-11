/** Greedy line spans; offsets may be UTF-8 bytes or UTF-16 units. No text is buffered. */
export class DocxCellLines {
  private position = 0;
  private start = 0;
  private end = 0;
  private width = 0;
  private inkWidth = 0;
  private breakStart = 0;
  private breakEnd = 0;
  private breakWidth = 0;
  private beforeBreak = 0;
  constructor(private readonly maximum: number) {}
  *add(character: string, length: number, advance: number): Generator<{start: number; end: number; width: number}> {
    if (character === '\n' || character === '\r') {
      yield this.finish();
      this.position += length;
      this.start = this.end = this.breakEnd = this.position;
      this.width = this.inkWidth = 0;
      return;
    }
    const space = character === ' ' || character === '\t';
    if (space) {
      if (this.end === this.position) {this.breakStart = this.position; this.beforeBreak = this.inkWidth;}
      this.breakEnd = this.position + length;
      this.breakWidth = this.width + advance;
    } else if (this.end > this.start && this.width + advance > this.maximum) {
      if (this.breakStart > this.start) {
        yield {start: this.start, end: this.breakStart, width: this.beforeBreak};
        this.start = this.breakEnd;
        this.width -= this.breakWidth;
      } else {
        yield {start: this.start, end: this.end, width: this.inkWidth};
        this.start = this.position;
        this.width = 0;
      }
      this.breakStart = this.start;
    }
    this.position += length;
    this.width += advance;
    if (!space) {this.end = this.position; this.inkWidth = this.width;}
  }
  finish() {return {start: this.start, end: this.end, width: this.inkWidth};}
}

export function docxCellMargin(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const points = Number(value) / 20;
  if (!value || [...value].some(char => char < '0' || char > '9') || !Number.isFinite(points) || points > 14400)
    throw new Error('Invalid DOCX cell margin');
  return points;
}
