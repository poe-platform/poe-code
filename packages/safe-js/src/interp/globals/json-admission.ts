import { Budget } from "../budget.js";

export type JsonAdmissionState = {
  charged: number;
  index: number;
  quoted: boolean;
  escaped: boolean;
  frames: {array: boolean; entries: number; expectingValue: boolean}[];
};

// JSON can expand into containers, property slots, source records and a second
// sandbox copy. Reserve a conservative bound before any native tree is built.
export function admitJson(text: string, budget: Budget, progress: JsonAdmissionState = {
  charged: 0, index: 0, quoted: false, escaped: false, frames: []
}): void {
  while (progress.charged < text.length) {budget.visitNode(); progress.charged++;}
  const reservation = {};
  const leaves: Array<() => void> = [];
  try {
    budget.setRetainedDataUsage(reservation, text.length * 16 + 8);
    for (const ignoredFrame of progress.frames) leaves.push(budget.enterCall());
    while (progress.index < text.length) {
      budget.visitNode();
      const character = text[progress.index]!;
      if (progress.quoted) {
        if (progress.escaped) progress.escaped = false;
        else if (character === "\\") progress.escaped = true;
        else if (character === '"') progress.quoted = false;
      } else if (!" \t\r\n".includes(character)) {
        const frame = progress.frames.at(-1);
        if (frame?.array && frame.expectingValue && character !== "]") {
          budget.allocateArrayLength(frame.entries + 1);
          frame.entries++;
          frame.expectingValue = false;
        }
        if (character === '"') progress.quoted = true;
        else if (character === "[" || character === "{") {
          leaves.push(budget.enterCall());
          progress.frames.push({array: character === "[", entries: 0, expectingValue: true});
        } else if (character === "]" || character === "}") {progress.frames.pop(); leaves.pop()?.();}
        else if (character === "," && frame?.array) frame.expectingValue = true;
        else if (character === ":" && frame && !frame.array) {
          budget.allocateCollectionEntries(frame.entries + 1);
          frame.entries++;
        }
      }
      progress.index++;
    }
    // Grammar validation stays native, after admission. The scan never decodes
    // strings or builds objects, including for malformed input.
  } finally {
    for (const leave of leaves) leave();
    budget.setRetainedDataUsage(reservation, 0);
  }
}
