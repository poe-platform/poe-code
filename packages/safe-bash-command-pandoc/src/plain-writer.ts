import type { Block, Caption, Inline } from "./ast-types.js";
import type { AdapterContext, Document, SerializedDocument } from "./types.js";
import {plainCharacterWidth, plainCellLeftPadding} from "./plain-table.js";
import { PandocError } from "./errors.js";

/** Pandoc's Unicode script alphabet excludes letters and existing scripts. */
export function plainScriptText(text: string, subscript: boolean): string | undefined {
  let output = "";
  for (const char of text) {
    const index = "0123456789+-=()−".indexOf(char);
    if (index >= 0) output += (subscript ? "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎₋" : "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾⁻")[index];
    else if (/[\t\n\v\f\r\p{Zs}]/u.test(char)) output += char;
    else return undefined;
  }
  return output;
}

export function plainListPrefix(start: number, index: number, style: string, delimiter: string): string {
  let n = start + index, numeral = String(n);
  if (style === "LowerAlpha" || style === "UpperAlpha") {
    numeral = String.fromCharCode((style === "LowerAlpha" ? 97 : 65) + (Math.max(1, start) - 1 + index) % 26);
  } else if (style === "LowerRoman" || style === "UpperRoman") {
    numeral = n < 0 || n >= 4000 ? "?" : "";
    if (!numeral) for (const [value, digits] of [[1000,"M"],[900,"CM"],[500,"D"],[400,"CD"],[100,"C"],[90,"XC"],[50,"L"],[40,"XL"],[10,"X"],[9,"IX"],[5,"V"],[4,"IV"],[1,"I"]] as const) {
      while (n >= value) {numeral += digits; n -= value;}
    }
    if (style === "LowerRoman") numeral = numeral.toLowerCase();
  }
  const marker = delimiter === "TwoParens" ? "(" + numeral + ")" : numeral + (delimiter === "OneParen" ? ")" : ".");
  return (marker + " ").padEnd(4);
}

class Plain {
  private smallCaps = 0;
  constructor(readonly context: AdapterContext) {}
  join(parts: readonly string[], separator = ""): string {
    const length = parts.reduce((sum, part) => sum + part.length, 0) + Math.max(0, parts.length - 1) * separator.length;
    this.context.checkpoint(length + 1);
    this.context.bound("outputBytes", length);
    this.context.charge("retainedBytes", length * 2);
    this.context.charge("references", parts.length);
    return parts.join(separator);
  }
  fail(path: string, message: string): never {
    throw new PandocError("E_CAPABILITY", this.context.operation ?? "write", message, "plain", path);
  }
  raw(source: string, path: string): string {
    if(!this.context.rawContent || this.context.rawContent === "reject") this.fail(path, "Plain cannot interpret raw content; use an explicit rawContent source policy");
    this.context.report({code: "W_RAW_CONTENT", operation: this.context.operation ?? "write", format: "plain", location: path, message: "Raw source retained verbatim; its meaning is unsupported"});
    return source || " ";
  }
  async subscriptInlines(nodes: readonly Inline[]): Promise<boolean> {
    for (const node of nodes) {
      await this.context.cooperate();
      if (node.t === "Span" ? !await this.subscriptInlines(node.c[1]) : !["Str", "Space", "SoftBreak", "LineBreak"].includes(node.t)) return false;
    }
    return true;
  }
  async inline(nodes: readonly Inline[], path: string, enclosed = false): Promise<string> {
    return (await this.inlineContent(nodes, path, enclosed)).text;
  }
  async inlineContent(nodes: readonly Inline[], path: string, enclosed = false): Promise<{text: string; leading: boolean; trailing: boolean; breaks: number[]}> {
    const parts: string[] = [];
    const breaks: number[] = [];
    let length = 0;
    let leading = false, trailing = false;
    for(const [i, node] of nodes.entries()) {
      await this.context.cooperate();
      const p = `${path}[${i}]`;
      let text = "", start = false, end = false;
      let childBreaks: number[] = [], prefix = 0;
      switch(node.t) {
        case "Str": {
          if (this.smallCaps) {
            this.context.checkpoint(node.c.length + 1);
            this.context.charge("retainedBytes", node.c.length * 6);
          }
          text = this.smallCaps ? node.c.toUpperCase() : node.c; break;
        }
        case "SmallCaps": {
          this.smallCaps++;
          try {({text, leading: start, trailing: end, breaks: childBreaks} = await this.inlineContent(node.c, `${p}.c`));}
          finally {this.smallCaps--;}
          break;
        }
        case "Space": start = end = true; break;
        case "SoftBreak": if (this.context.wrap === "preserve") text = "\n"; else start = end = true; break;
        case "LineBreak": text = "\n"; break;
        case "Strikeout": {
          if (node.c.length) {
            ({text, breaks: childBreaks} = await this.inlineContent(node.c, `${p}.c`, true));
            text = this.join(["~~", text, "~~"]); prefix = 2;
          }
          break;
        }
        case "Subscript": case "Superscript": {
          ({text, leading: start, trailing: end} = await this.inlineContent(node.c, `${p}.c`));
          this.context.checkpoint(text.length + 1);
          this.context.charge("retainedBytes", text.length * 2);
          // Native Pandoc retries rendered content as superscript when the
          // subscript contains other inline kinds (for example Emph or Code).
          const script = plainScriptText(text, node.t === "Subscript" && await this.subscriptInlines(node.c));
          if (script !== undefined) text = script;
          else {
            text = this.join([node.t === "Subscript" ? "_(" : "^(", start ? " " : "", text, end ? " " : "", ")"]);
            start = end = false;
          }
          break;
        }
        case "Code": text = node.c[1]; break;
        case "Math": this.fail(p, "Plain cannot preserve math meaning"); break;
        case "Cite": this.fail(p, "Plain cannot resolve citation meaning"); break;
        case "RawInline": text = this.raw(node.c[1], p); break;
        case "Quoted": {
          const double = node.c[0] === "DoubleQuote";
          ({text, breaks: childBreaks} = await this.inlineContent(node.c[1], `${p}.c[1]`, true));
          text = this.join([double ? "“" : "‘", text, double ? "”" : "’"]); prefix = 1; break;
        }
        case "Link": ({text, leading: start, trailing: end, breaks: childBreaks} = await this.inlineContent(node.c[1], `${p}.c[1]`)); break;
        case "Image": {
          const alternate = node.c[1];
          if (!(alternate.length === 1 && alternate[0]?.t === "Str" && alternate[0].c === node.c[2][0]))
            ({text, breaks: childBreaks} = await this.inlineContent(alternate, `${p}.c[1]`, true));
          text = this.join(["[", text, "]"]); prefix = 1; break;
        }
        case "Note": text = this.join(["[note: ", await this.blocks(node.c, `${p}.c`), "]"]); break;
        case "Span": ({text, leading: start, trailing: end, breaks: childBreaks} = await this.inlineContent(node.c[1], `${p}.c[1]`)); break;
        default: ({text, leading: start, trailing: end, breaks: childBreaks} = await this.inlineContent(node.c, `${p}.c`));
      }
      // Keep layout separators separate from literal Str/Code whitespace until
      // visible output arrives. Empty wrappers carry their separators outward.
      if (!parts.length) leading ||= start;
      if (text) {
        if (parts.length && (trailing || start) && !parts.at(-1)!.endsWith("\n") && !text.startsWith("\n")) {
          this.context.charge("references", 1); breaks.push(length++); parts.push(" ");
        }
        this.context.charge("references", childBreaks.length);
        for (const position of childBreaks) breaks.push(length + prefix + position);
        parts.push(text);
        length += text.length;
        trailing = end;
      } else trailing ||= start || end;
    }
    let text = this.join(parts);
    if (enclosed) {
      if (leading) {
        for (let i = 0; i < breaks.length; i++) breaks[i]!++;
        this.context.charge("references", 1); breaks.unshift(0);
      }
      if (trailing && text) {this.context.charge("references", 1); breaks.push(text.length + (leading ? 1 : 0));}
      text = this.join([leading ? " " : "", text, trailing && text ? " " : ""]);
    }
    return {text, leading, trailing, breaks};
  }
  indent(text: string, first: string, rest: string): string {
    // Charge before split/map allocate; retain whitespace on code lines.
    this.context.charge("retainedBytes", (text.length + (text.length + 1) * Math.max(first.length, rest.length)) * 2);
    return this.join(text.split("\n").map((line, i) => line ? (i ? rest : first) + line : ""), "\n");
  }
  wrap(text: string, breaks: readonly number[]): string {
    if (this.context.wrap === "none" || this.context.wrap === "preserve" || this.context.wrap === undefined && this.context.columns === undefined) return text;
    const width = this.context.columns ?? 72;
    this.context.charge("retainedBytes", text.length * 4);
    this.context.charge("references", text.length + 1);
    const lines: string[] = [];
    let offset = 0, nextBreak = 0;
    for (const line of text.split("\n")) {
      let out = ""; let word = ""; let outWidth = 0; let wordWidth = 0;
      const append = () => {
        if (!word) return;
        if (out && outWidth + 1 + wordWidth > width) {lines.push(out); out = word; outWidth = wordWidth;}
        else {outWidth += (out ? 1 : 0) + wordWidth; out += (out ? " " : "") + word;}
        word = ""; wordWidth = 0;
      };
      for (const ch of line) {
        this.context.checkpoint();
        if (offset === breaks[nextBreak]) {append(); nextBreak++;}
        else {word += ch; wordWidth++;}
        offset += ch.length;
      }
      append(); lines.push(out);
      offset++;
    }
    return this.join(lines, "\n");
  }
  async caption(caption: Caption, path: string): Promise<string> {
    return this.join([caption[0] ? await this.inline(caption[0], `${path}[0]`) : "", await this.blocks(caption[1], `${path}[1]`)].filter(Boolean), "\n\n");
  }
  async blocks(nodes: readonly Block[], path: string, flatten = false): Promise<string> {
    const parts: string[] = [];
    let previous: Block["t"] | undefined;
    for(const [i, node] of nodes.entries()) {
      await this.context.cooperate();
      const p = `${path}[${i}]`;
      let value = "";
      switch(node.t) {
        case "Plain": case "Para": {
          // Only semantic separators may wrap; spaces inside Str/Code are literal.
          const {text, breaks} = await this.inlineContent(node.c, `${p}.c`);
          value = flatten ? text : this.wrap(text, breaks); break;
        }
        case "Header": value = await this.inline(node.c[2], `${p}.c[2]`); break;
        case "HorizontalRule": value = flatten ? "" : "-".repeat(72); break;
        case "CodeBlock": {
          const code = node.c[1];
          if (flatten) {value = code; break;}
          let end = code.length;
          while (end && code[end - 1] === "\n") end--;
          if (end) value = this.indent(code.slice(0, end), "    ", "    ");
          break;
        }
        case "RawBlock": value = this.raw(node.c[1], p); break;
        case "LineBlock": {const lines: string[] = []; for(const [j, line] of node.c.entries()) lines.push(await this.inline(line, `${p}.c[${j}]`)); value = this.join(lines, "\n"); break;}
        case "BlockQuote": {const content = await this.blocks(node.c, `${p}.c`, flatten); if(content) value = flatten ? content : this.indent(content, "  ", "  "); break;}
        case "Div": value = await this.blocks(node.c[1], `${p}.c[1]`, flatten); break;
        case "Figure": {
          const body = node.c[2], block = body[0];
          if (flatten) {value = await this.blocks(body, `${p}.c[2]`, true); break;}
          // Pandoc's implicit image figure uses the long caption as its label.
          // Other figures project only their body.
          if (body.length === 1 && block?.t === "Plain" && block.c.length === 1 && block.c[0]?.t === "Image" && !block.c[0].c[0][0] && !node.c[0][0] && !node.c[0][1].length && !node.c[0][2].length) {
            value = this.join(["[", await this.blocks(node.c[1][1], `${p}.c[1][1]`, true), "]"]);
          } else value = await this.blocks(body, `${p}.c[2]`);
          break;
        }
        case "BulletList": case "OrderedList": {
          const items = node.t === "BulletList" ? node.c : node.c[1];
          const rendered: string[] = [];
          for(const [j, item] of items.entries()) {
            const prefix = node.t === "BulletList" ? "- " : plainListPrefix(node.c[0][0], j, node.c[0][1], node.c[0][2]);
            const content = await this.blocks(item, `${p}.c${node.t === "OrderedList" ? "[1]" : ""}[${j}]`, flatten);
            rendered.push(flatten ? content : content ? this.indent(content, prefix, " ".repeat(prefix.length)) : prefix);
          }
          const loose = items.some(item => item.length && item[0]!.t !== "Plain" && (item.length > 1 || item[0]!.t !== "BulletList" && item[0]!.t !== "OrderedList"));
          value = this.join(rendered, flatten ? "" : loose ? "\n\n" : "\n"); break;
        }
        case "DefinitionList": {
          const entries: string[] = [];
          for(const [j, [term, definitions]] of node.c.entries()) {
            const content = [await this.inline(term, `${p}.c[${j}][0]`)];
            if (flatten) content.push(": ");
            for(const [k, definition] of definitions.entries()) {
              const text = await this.blocks(definition, `${p}.c[${j}][1][${k}]`, flatten);
              content.push(flatten ? text : this.indent(text, "  ", "  "));
            }
            entries.push(this.join(content, flatten ? "" : "\n"));
          }
          value = this.join(entries, flatten ? "" : "\n\n"); break;
        }
        case "Table": {
          const rows: string[][] = [], flatRows: string[] = [], widths = node.c[2].map(() => 2);
          let simple = widths.length > 0;
          const sections = [[node.c[3][1], `${p}.c[3][1]`] as const, ...node.c[4].flatMap((body, j) => [[body[2], `${p}.c[4][${j}][2]`] as const, [body[3], `${p}.c[4][${j}][3]`] as const]), [node.c[5][1], `${p}.c[5][1]`] as const];
          for(const [section, path] of sections) for(const [j, row] of section.entries()) {
            const cells: string[] = [];
            for(const [k, cell] of row[1].entries()) {
              const cp = `${path}[${j}][1][${k}]`;
              if(!flatten && (cell[2] !== 1 || cell[3] !== 1)) {
                simple = false;
                if(!this.context.lossy) this.fail(cp, "Flattened cell span");
                this.context.report({code: "W_TABLE_LOSS", operation: this.context.operation ?? "write", format: "plain", location: cp, message: "Flattened cell span"});
              }
              const text = await this.blocks(cell[4], `${cp}[4]`, flatten);
              cells.push(text);
              if (flatten) continue;
              if (/[\n\r\t]/u.test(text)) simple = false;
              let width = 2;
              for (const character of text) {this.context.checkpoint(); width += plainCharacterWidth(character);}
              widths[k] = Math.max(widths[k] ?? 2, width);
            }
            if (cells.length !== node.c[2].length) simple = false;
            flatRows.push(this.join(cells, flatten ? "" : "\t"));
            rows.push(cells);
          }
          if (flatten) {value = this.join(flatRows, "\n"); break;}
          const caption = await this.caption(node.c[1], `${p}.c[1]`);
          const rendered: string[] = [];
          for (const [j, row] of rows.entries()) {
            if (!simple) {rendered.push(flatRows[j]!); continue;}
            const cells: string[] = [];
            for (const [k, text] of row.entries()) {
              let width = 0;
              for (const character of text) {this.context.checkpoint(); width += plainCharacterWidth(character);}
              const padding = widths[k]! - width, left = plainCellLeftPadding(node.c[2][k]![0], padding);
              this.context.bound("outputBytes", text.length + padding);
              this.context.charge("retainedBytes", padding * 2);
              cells.push(this.join([" ".repeat(left), text, k + 1 < row.length ? " ".repeat(padding - left) : ""]));
            }
            rendered.push(this.join(["  ", this.join(cells, " ")]));
            if (j + 1 === node.c[3][1].length) {
              const length = widths.reduce((a, b) => a + b + 1, 1);
              this.context.bound("outputBytes", length);
              this.context.charge("retainedBytes", length * 2);
              rendered.push(this.join(["  ", this.join(widths.map(width => "-".repeat(width)), " ")]));
            }
          }
          value = this.join([...(caption ? [caption] : []), this.join(rendered, "\n")], caption ? "\n" : ""); break;
        }
      }
      if (flatten) {
        // Flattened block boundaries are LineBreaks; adjacent boundaries coalesce.
        if (i && parts.at(-1) !== "\n") parts.push("\n");
        if (value) parts.push(value);
      } else if(value) {if(parts.length) parts.push(previous === "Plain" ? "\n" : "\n\n"); parts.push(value); previous = node.t;}
    }
    return this.join(parts);
  }
}
export async function writePlain(document: Document, context: AdapterContext): Promise<SerializedDocument> {
  const out = new Plain(context);
  const text = await out.blocks(document.blocks, "$.blocks");
  return {kind: "text", text: out.join([text, "\n"])};
}
