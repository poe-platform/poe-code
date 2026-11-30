import type { CST } from "yaml";

export function unicodeBreak(character: string): boolean {
  return character === "\u0085" || character === "\u2028" || character === "\u2029";
}

// The lexer uses LF at the same UTF-16 offsets. Decode retained breaks from the
// original scalar, so LS/PS never need a sentinel that could collide with data.
export function unicodeBlockValue(token: CST.BlockScalar, source: string): string {
  const headerToken = token.props.find(item => item.type === "block-scalar-header");
  const header = headerToken && "source" in headerToken ? headerToken.source : "";
  const digit = [...header].find(character => character >= "1" && character <= "9");
  const lines: { text: string; break: string; indent: number }[] = [];
  let start = 0;
  for (let index = 0; index < source.length; index++) {
    const character = source[index]!;
    if (character !== "\n" && character !== "\r" && !unicodeBreak(character)) continue;
    const text = source.slice(start, index);
    let indent = 0;
    while (text[indent] === " ") indent++;
    lines.push({ text, indent, break: character === "\u2028" || character === "\u2029" ? character : "\n" });
    if (character === "\r" && source[index + 1] === "\n") index++;
    start = index + 1;
  }
  if (start < source.length) {
    const text = source.slice(start);
    let indent = 0;
    while (text[indent] === " ") indent++;
    lines.push({ text, indent, break: text.length === indent ? "\n" : "" });
  }
  const inferredIndent = lines.find(line => line.text.length > line.indent)?.indent
    ?? lines.reduce((max, line) => Math.max(max, line.indent), token.indent + 1);
  const indent = digit ? token.indent + Number(digit) : inferredIndent;
  let value = "", leading = "", trailing = "";
  let previousMore = false, content = false;
  for (const line of lines) {
    const text = line.text.slice(indent);
    if (!text) { trailing += line.break; continue; }
    const more = text[0] === " " || text[0] === "\t";
    if (header[0] === ">" && leading === "\n" && !previousMore && !more) value += trailing || " ";
    else value += leading + trailing;
    value += text;
    leading = line.break;
    trailing = "";
    previousMore = more;
    content = true;
  }
  if (!header.includes("-")) value += leading;
  if (header.includes("+")) value += trailing;
  // Empty clip blocks contain no scalar content, including no retained break.
  return !content && !header.includes("+") ? "" : value;
}

export function unicodeFlowSource(source: string, double: boolean): string {
  let result = "";
  for (let index = 0; index < source.length;) {
    const character = source[index]!;
    if (double && character === "\\" && !unicodeBreak(source[index + 1] ?? "") && source[index + 1] !== "\n" && source[index + 1] !== "\r") {
      result += source.slice(index, index + 2); index += 2; continue;
    }
    const escaped = double && character === "\\";
    let cursor = index + (escaped ? 1 : 0), breaks = "";
    while (cursor < source.length) {
      const next = source[cursor]!;
      if (next === " " || next === "\t") { cursor++; continue; }
      if (next !== "\r" && next !== "\n" && !unicodeBreak(next)) break;
      breaks += next === "\u2028" || next === "\u2029" ? next : "\n";
      if (next === "\r" && source[cursor + 1] === "\n") cursor++;
      cursor++;
    }
    if (!breaks) {
      const end = Math.max(index + 1, cursor);
      result += source.slice(index, end);
      index = end;
      continue;
    }
    const folded = escaped ? breaks.slice(1) : breaks[0] === "\n" ? breaks.slice(1) || " " : breaks;
    for (const next of folded) result += double ? next === "\n" ? "\\n" : next === "\u2028" ? "\\L" : next === "\u2029" ? "\\P" : next : next;
    index = cursor;
  }
  return result;
}
