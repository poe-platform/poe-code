import { ScadSyntaxError, type Diagnostic, type SourceLocation } from "./ast.js";
import { identifierStart, identifierContinue } from "./unicode-ranges.js";

export interface Token {
  kind: "identifier" | "number" | "string" | "path" | "symbol" | "eof";
  text: string;
  location: SourceLocation;
}

function digit(character: string): boolean { return character >= "0" && character <= "9"; }
function letter(character: string, continuing = false): boolean {
  if (character >= "a" && character <= "z" || character >= "A" && character <= "Z" || character === "_" || character === "$") return true;
  const point = character.normalize("NFC").codePointAt(0);
  if (point === undefined || point < 128) return false;
  const ranges = continuing ? identifierContinue : identifierStart;
  let low = 0, high = ranges.length / 2;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (point < ranges[middle * 2]!) high = middle;
    else if (point > ranges[middle * 2 + 1]!) low = middle + 1;
    else return true;
  }
  return false;
}

/** Streaming lexer: large files never need a second, fully tokenized copy. */
export class Lexer {
  private offset = 0;
  private line = 1;
  private column = 1;
  private pathExpected = false;

  constructor(private readonly source: string, private readonly file: string,
    private readonly onDiagnostic?: (diagnostic: Diagnostic) => void) {}

  private location(): SourceLocation {
    return { file: this.file, offset: this.offset, line: this.line, column: this.column };
  }

  private advance(): string {
    const character = String.fromCodePoint(this.source.codePointAt(this.offset)!);
    this.offset += character.length;
    if (character === "\n") { this.line++; this.column = 1; }
    else this.column++;
    return character;
  }

  next(): Token {
    while (this.offset < this.source.length) {
      const character = this.source[this.offset]!;
      if (" \t\r\n\v\f\u00a0\ufeff".includes(character)) { this.advance(); continue; }
      if (character === "/" && this.source[this.offset + 1] === "/") {
        while (this.offset < this.source.length && this.source[this.offset] !== "\n") this.advance();
        continue;
      }
      if (character === "/" && this.source[this.offset + 1] === "*") {
        const location = this.location();
        this.advance(); this.advance();
        while (this.offset < this.source.length && !(this.source[this.offset] === "*" && this.source[this.offset + 1] === "/")) this.advance();
        if (this.offset === this.source.length) throw new ScadSyntaxError("unterminated comment", location);
        this.advance(); this.advance();
        continue;
      }
      break;
    }
    const location = this.location();
    if (this.offset === this.source.length) return { kind: "eof", text: "", location };
    const character = this.advance();
    if (this.pathExpected) {
      this.pathExpected = false;
      if (character !== "<") throw new ScadSyntaxError("expected '<' before library path", location);
      const start = this.offset;
      while (this.offset < this.source.length && this.source[this.offset] !== ">") this.advance();
      if (this.offset === this.source.length) throw new ScadSyntaxError("unterminated library path", location);
      const text = this.source.slice(start, this.offset);
      this.advance();
      return { kind: "path", text, location };
    }
    if (letter(character)) {
      while (this.offset < this.source.length) {
        const next = String.fromCodePoint(this.source.codePointAt(this.offset)!);
        if (!letter(next, true) && !digit(next)) break;
        this.advance();
      }
      const text = this.source.slice(location.offset, this.offset).normalize("NFC");
      this.pathExpected = text === "include" || text === "use";
      return { kind: "identifier", text, location };
    }
    if (digit(character) || character === "." && digit(this.source[this.offset] ?? "")) {
      let numericEnd = this.offset;
      while (digit(this.source[numericEnd] ?? "")) numericEnd++;
      if (character !== "." && this.source[numericEnd] === ".") {
        numericEnd++;
        while (digit(this.source[numericEnd] ?? "")) numericEnd++;
      }
      if (this.source[numericEnd] === "e" || this.source[numericEnd] === "E") {
        let exponentEnd = numericEnd + 1;
        if (this.source[exponentEnd] === "+" || this.source[exponentEnd] === "-") exponentEnd++;
        if (digit(this.source[exponentEnd] ?? "")) {
          while (digit(this.source[exponentEnd] ?? "")) exponentEnd++;
          numericEnd = exponentEnd;
        }
      }
      if (character === "0" && this.source[this.offset] === "x") {
        let hexEnd = this.offset + 1;
        while (this.source[hexEnd] !== undefined && "0123456789abcdefABCDEF".includes(this.source[hexEnd]!)) hexEnd++;
        if (hexEnd > this.offset + 1) numericEnd = hexEnd;
      }
      let identifierEnd = this.offset;
      if (character !== ".") {
        while (identifierEnd < this.source.length) {
          const next = String.fromCodePoint(this.source.codePointAt(identifierEnd)!);
          if (!letter(next, true) && !digit(next)) break;
          identifierEnd += next.length;
        }
      }
      const kind = identifierEnd > numericEnd ? "identifier" : "number";
      const end = Math.max(identifierEnd, numericEnd);
      while (this.offset < end) this.advance();
      return { kind, text: this.source.slice(location.offset, this.offset).normalize("NFC"), location };
    }
    if (character === '"') {
      let text = "";
      while (this.offset < this.source.length) {
        const next = this.advance();
        if (next === '"') return { kind: "string", text, location };
        if (next !== "\\") { text += next; continue; }
        if (this.offset === this.source.length) break;
        const escaped = this.advance();
        if (escaped === "n") text += "\n";
        else if (escaped === "t") text += "\t";
        else if (escaped === "r") text += "\r";
        else if (escaped === "\\" || escaped === '"') text += escaped;
        else {
          const count = escaped === "u" ? 4 : escaped === "U" ? 6 : escaped === "x" ? 2 : 0;
          const hex = this.source.slice(this.offset, this.offset + count);
          const point = Number.parseInt(hex, 16);
          if (count > 0 && hex.length === count && [...hex].every(value => "0123456789abcdefABCDEF".includes(value))
            && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) && (escaped !== "x" || point > 0 && point < 128)) {
            for (let i = 0; i < count; i++) this.advance();
            text += point === 0 ? " " : String.fromCodePoint(point);
          } else {
            this.onDiagnostic?.({ severity: "warning", message: "Undefined escape sequence", location });
            text += escaped;
          }
        }
      }
      throw new ScadSyntaxError("unterminated string", location);
    }
    const pair = character + (this.source[this.offset] ?? "");
    if (["==", "!=", "<=", ">=", "&&", "||", "<<", ">>"].includes(pair)) {
      this.advance();
      return { kind: "symbol", text: pair, location };
    }
    if ("{}[]();,:.?+-*/%^!#=<>|&~".includes(character)) return { kind: "symbol", text: character, location };
    throw new ScadSyntaxError(`unexpected character '${character}'`, location);
  }
}
