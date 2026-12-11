/** Body fields other than PAGE retain their cached display text. */
export function isDocxPageField(instruction: string): boolean {
  if (instruction.length > 256) return false;
  const words: string[] = [];
  let word = "";
  for (const char of instruction) {
    if (char.trim()) word += char;
    else if (word) { words.push(word.toUpperCase()); word = ""; }
  }
  if (word) words.push(word.toUpperCase());
  return words[0] === "PAGE" && (words.length === 1 || words.length === 3 && words[1] === "\\*" && words[2] === "MERGEFORMAT");
}

export class DocxBodyFields {
  private depth = 0;
  private instruction = "";
  private result = false;
  suppress = false;

  marker(type: string | undefined): boolean {
    if (type === "begin") {
      if (this.depth++ === 0) { this.instruction = ""; this.result = false; this.suppress = false; }
    } else if (type === "separate" && this.depth === 1 && !this.result) {
      this.result = true;
      this.suppress = isDocxPageField(this.instruction);
      return this.suppress;
    } else if (type === "end" && this.depth && --this.depth === 0) {
      const page = !this.result && isDocxPageField(this.instruction);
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
