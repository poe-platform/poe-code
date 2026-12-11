import { CMap } from "../vendor/pdfjs-fonts.mjs";

/** Shared immutable ranges avoid expanding the predefined map for every font. */
export class UnicodeCMap extends CMap {
  constructor(private readonly horizontalRanges: Uint32Array, private readonly verticalRanges: Uint32Array, vertical: boolean, onAllocation: (bytes: number) => void, private readonly ucs2 = false) {
    super(true, onAllocation);
    onAllocation(1024);
    this.vertical = vertical;
    if (ucs2) this.addCodespaceRange(2, 0, 0xffff);
    else {
      this.addCodespaceRange(2, 0, 0xd7ff);
      this.addCodespaceRange(4, 0xd800dc00, 0xdbffdfff);
      this.addCodespaceRange(2, 0xe000, 0xffff);
    }
  }

  override readCharCode(input: Pick<string, "charCodeAt">, offset: number, result: { charcode: number; length: number }): void {
    const high = (input.charCodeAt(offset) << 8) | input.charCodeAt(offset + 1);
    const low = (input.charCodeAt(offset + 2) << 8) | input.charCodeAt(offset + 3);
    // Invalid surrogate units still occupy two bytes; do not shift later text.
    const pair = !this.ucs2 && high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
    result.charcode = pair ? high * 65536 + low : high;
    result.length = pair ? 4 : 2;
  }

  override lookup(code: number): number | undefined {
    for (const ranges of this.vertical ? [this.verticalRanges, this.horizontalRanges] : [this.horizontalRanges]) {
      let low = 0, high = ranges.length / 3 - 1;
      while (low <= high) {
        const middle = Math.floor((low + high) / 2), index = middle * 3;
        if (code < ranges[index]!) high = middle - 1;
        else if (code > ranges[index + 1]!) low = middle + 1;
        else return ranges[index + 2]! + code - ranges[index]!;
      }
    }
    return undefined;
  }
}
