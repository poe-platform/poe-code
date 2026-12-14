/** Recognized body fields; unsupported instructions retain their cached display text. */
export function docxBodyField(instruction: string): false | "PAGE" | "NUMPAGES" | "TITLE" | "KEYWORDS" | "SUBJECT" | "REVNUM" | "COMMENTS" | "AUTHOR" | "LASTSAVEDBY" | "DOCPROPERTY LASTSAVEDBY" {
  if (instruction.length > 256) return false;
  const words: string[] = [];
  let word = "";
  for (const char of instruction) {
    if (char.trim()) word += char;
    else if (word) { words.push(word.toUpperCase()); word = ""; }
  }
  if (word) words.push(word.toUpperCase());
  if (words[0] === "DOCPROPERTY") {
    const property = words[1]?.startsWith('"') && words[1].endsWith('"') ? words[1].slice(1, -1) : words[1];
    if (property === "KEYWORDS" || property === "TITLE" || property === "SUBJECT" || property === "COMMENTS") words.splice(0, 2, property);
    if (property === "LASTSAVEDBY") words.splice(0, 2, "DOCPROPERTY LASTSAVEDBY");
    if (property === "REVISIONNUMBER") words.splice(0, 2, "REVNUM");
  }
  return (words[0] === "PAGE" || words[0] === "NUMPAGES" || words[0] === "KEYWORDS" || words[0] === "TITLE" || words[0] === "SUBJECT" || words[0] === "REVNUM" || words[0] === "COMMENTS" || words[0] === "AUTHOR" || words[0] === "LASTSAVEDBY" || words[0] === "DOCPROPERTY LASTSAVEDBY") && (words.length === 1 || words.length === 3 && words[1] === "\\*" && words[2] === "MERGEFORMAT") ? words[0] : false;
}

export function docxPageField(instruction: string): false | "PAGE" | "NUMPAGES" {
  const field = docxBodyField(instruction);
  return field === "PAGE" || field === "NUMPAGES" ? field : false;
}

export class DocxBodyFields {
  private depth = 0;
  private instruction = "";
  private result = false;
  suppress = false;
  document: {name: "title" | "keywords" | "subject" | "editing-cycles" | "description" | "initial-creator" | "creator"; id: number; fixed: boolean} | undefined;
  private id = 0;
  private fixed = false;

  marker(type: string | undefined, id = 0, fixed = false): false | "PAGE" | "NUMPAGES" {
    if (type === "begin") {
      if (this.depth++ === 0) { this.instruction = ""; this.result = false; this.suppress = false; this.document = undefined; this.id = id; this.fixed = fixed; }
    } else if (type === "separate" && this.depth === 1 && !this.result) {
      this.result = true;
      const field = docxBodyField(this.instruction);
      if (field === "KEYWORDS" || field === "TITLE" || field === "SUBJECT" || field === "REVNUM" || field === "COMMENTS" || field === "AUTHOR" || field === "LASTSAVEDBY" || field === "DOCPROPERTY LASTSAVEDBY") { this.document = {name: field === "KEYWORDS" ? "keywords" : field === "TITLE" ? "title" : field === "SUBJECT" ? "subject" : field === "REVNUM" ? "editing-cycles" : field === "COMMENTS" ? "description" : field === "AUTHOR" ? "initial-creator" : "creator", id: this.id, fixed: field === "AUTHOR" || field === "LASTSAVEDBY" || this.fixed}; return false; }
      this.suppress = !!field;
      return field;
    } else if (type === "end" && this.depth && --this.depth === 0) {
      const page = !this.result && docxBodyField(this.instruction);
      this.document = undefined;
      this.suppress = false;
      return page === "PAGE" || page === "NUMPAGES" ? page : false;
    }
    return false;
  }

  addInstruction(text: string): void {
    // Keep at most one extra character to mark an oversized instruction as opaque.
    if (this.depth === 1 && !this.result) this.instruction += text.slice(0, 257 - this.instruction.length);
  }
}
