/** Body fields other than PAGE and NUMPAGES retain their cached display text. */
export function docxPageField(instruction: string): false | "PAGE" | "NUMPAGES" {
  if (instruction.length > 256) return false;
  const words: string[] = [];
  let word = "";
  for (const char of instruction) {
    if (char.trim()) word += char;
    else if (word) { words.push(word.toUpperCase()); word = ""; }
  }
  if (word) words.push(word.toUpperCase());
  return (words[0] === "PAGE" || words[0] === "NUMPAGES") && (words.length === 1 || words.length === 3 && words[1] === "\\*" && words[2] === "MERGEFORMAT") ? words[0] : false;
}

export class DocxBodyFields {
  private depth = 0;
  private instruction = "";
  private result = false;
  suppress = false;

  marker(type: string | undefined): false | "PAGE" | "NUMPAGES" {
    if (type === "begin") {
      if (this.depth++ === 0) { this.instruction = ""; this.result = false; this.suppress = false; }
    } else if (type === "separate" && this.depth === 1 && !this.result) {
      this.result = true;
      const field = docxPageField(this.instruction);
      this.suppress = !!field;
      return field;
    } else if (type === "end" && this.depth && --this.depth === 0) {
      const page = !this.result && docxPageField(this.instruction);
      this.suppress = false;
      return page;
    }
    return false;
  }

  addInstruction(text: string): void {
    // Keep at most one extra character to mark an oversized instruction as opaque.
    if (this.depth === 1 && !this.result) this.instruction += text.slice(0, 257 - this.instruction.length);
  }
}
