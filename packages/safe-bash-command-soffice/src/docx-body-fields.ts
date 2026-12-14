/** Recognized body fields; unsupported instructions retain their cached display text. */
export function docxBodyField(instruction: string): false | "PAGE" | "NUMPAGES" | "TITLE" {
  if (instruction.length > 256) return false;
  const words: string[] = [];
  let word = "";
  for (const char of instruction) {
    if (char.trim()) word += char;
    else if (word) { words.push(word.toUpperCase()); word = ""; }
  }
  if (word) words.push(word.toUpperCase());
  if (words[0] === "DOCPROPERTY" && (words[1] === "TITLE" || words[1] === '"TITLE"')) words.splice(0, 2, "TITLE");
  return (words[0] === "PAGE" || words[0] === "NUMPAGES" || words[0] === "TITLE") && (words.length === 1 || words.length === 3 && words[1] === "\\*" && words[2] === "MERGEFORMAT") ? words[0] : false;
}

export function docxPageField(instruction: string): false | "PAGE" | "NUMPAGES" {
  const field = docxBodyField(instruction);
  return field === "TITLE" ? false : field;
}

export class DocxBodyFields {
  private depth = 0;
  private instruction = "";
  private result = false;
  suppress = false;
  title: {id: number; fixed: boolean} | undefined;
  private id = 0;
  private fixed = false;

  marker(type: string | undefined, id = 0, fixed = false): false | "PAGE" | "NUMPAGES" {
    if (type === "begin") {
      if (this.depth++ === 0) { this.instruction = ""; this.result = false; this.suppress = false; this.title = undefined; this.id = id; this.fixed = fixed; }
    } else if (type === "separate" && this.depth === 1 && !this.result) {
      this.result = true;
      const field = docxBodyField(this.instruction);
      if (field === "TITLE") { this.title = {id: this.id, fixed: this.fixed}; return false; }
      this.suppress = !!field;
      return field;
    } else if (type === "end" && this.depth && --this.depth === 0) {
      const page = !this.result && docxBodyField(this.instruction);
      this.title = undefined;
      this.suppress = false;
      return page === "TITLE" ? false : page;
    }
    return false;
  }

  addInstruction(text: string): void {
    // Keep at most one extra character to mark an oversized instruction as opaque.
    if (this.depth === 1 && !this.result) this.instruction += text.slice(0, 257 - this.instruction.length);
  }
}
