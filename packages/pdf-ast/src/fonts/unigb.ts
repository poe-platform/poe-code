import { CMap } from "../vendor/pdfjs-fonts.mjs";
import { UNIGB_H, UNIGB_V } from "./unigb-data.js";

/** Shared immutable ranges avoid expanding the predefined map for every font. */
export class UniGBCMap extends CMap {
  constructor(vertical: boolean, onAllocation: (bytes: number) => void) {
    super(true, onAllocation);
    onAllocation(1024);
    this.vertical = vertical;
    this.addCodespaceRange(2, 0, 0xd7ff);
    this.addCodespaceRange(4, 0xd800dc00, 0xdbffdfff);
    this.addCodespaceRange(2, 0xe000, 0xffff);
  }

  override lookup(code: number): number | undefined {
    for (const ranges of this.vertical ? [UNIGB_V, UNIGB_H] : [UNIGB_H]) {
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
