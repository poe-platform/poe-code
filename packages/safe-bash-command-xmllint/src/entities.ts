import { XmlQueryError, type XmlBudget } from "safe-bash-xml-engine/limits";

// These ceilings apply even when the caller leaves ordinary XML quotas unlimited.
export const entitySourceLimit = 8 * 1024 * 1024;
const invalid = (message: string): never => { throw new SyntaxError(`Invalid XML: ${message}`); };
const exceeded = (): never => { throw new XmlQueryError("internal entity expansion limit exceeded", 5); };
const space = (c: string | undefined): boolean => c !== undefined && " \t\r\n".includes(c);

function nameStart(point: number): boolean {
  return point === 58 || point === 95 || point >= 65 && point <= 90 || point >= 97 && point <= 122
    || point >= 0xc0 && point <= 0xd6 || point >= 0xd8 && point <= 0xf6 || point >= 0xf8 && point <= 0x2ff
    || point >= 0x370 && point <= 0x37d || point >= 0x37f && point <= 0x1fff || point >= 0x200c && point <= 0x200d
    || point >= 0x2070 && point <= 0x218f || point >= 0x2c00 && point <= 0x2fef || point >= 0x3001 && point <= 0xd7ff
    || point >= 0xf900 && point <= 0xfdcf || point >= 0xfdf0 && point <= 0xfffd || point >= 0x10000 && point <= 0xeffff;
}
function validName(value: string): boolean {
  let first = true;
  for (const c of value) {
    const point = c.codePointAt(0)!;
    if (!nameStart(point) && (first || !(point === 45 || point === 46 || point >= 48 && point <= 57
      || point === 0xb7 || point >= 0x300 && point <= 0x36f || point >= 0x203f && point <= 0x2040))) return false;
    first = false;
  }
  return !first;
}
function entityValue(value: string): string {
  let result = "";
  for (let at = 0; at < value.length;) {
    if (!value.startsWith("&#", at)) {
      const point = value.codePointAt(at)!;
      if (!(point === 9 || point === 10 || point === 13 || point >= 32 && point <= 0xd7ff
        || point >= 0xe000 && point <= 0xfffd || point >= 0x10000 && point <= 0x10ffff)) invalid("invalid XML character");
      if (value[at] === "&") {
        const end = value.indexOf(";", at + 1);
        if (end < 0 || !validName(value.slice(at + 1, end))) invalid("invalid entity reference");
        result += value.slice(at, end + 1); at = end + 1;
      } else { const width = point > 0xffff ? 2 : 1; result += value.slice(at, at + width); at += width; }
      continue;
    }
    const end = value.indexOf(";", at + 2);
    if (end < 0) invalid("unterminated character reference");
    const hex = value[at + 2] === "x", digits = value.slice(at + (hex ? 3 : 2), end);
    let point = 0;
    if (!digits) invalid("empty character reference");
    for (const digit of digits) {
      const number = "0123456789abcdef".indexOf(digit.toLowerCase());
      if (number < 0 || number >= (hex ? 16 : 10)) invalid("invalid character reference");
      point = point * (hex ? 16 : 10) + number;
      if (point > 0x10ffff) invalid("invalid XML character");
    }
    if (!(point === 9 || point === 10 || point === 13 || point >= 32 && point <= 0xd7ff
      || point >= 0xe000 && point <= 0xfffd || point >= 0x10000 && point <= 0x10ffff)) invalid("invalid XML character");
    result += String.fromCodePoint(point); at = end + 1;
  }
  return result;
}

/** Internal general entities only. No resolver, catalog, filesystem or network authority. */
function* expandEntities(source: string, reserve: (bytes: number) => void): Generator<number, { text: string; doctype: string; prologNodes: number }, void> {
  const entities = new Map<string, string>();
  let at = 0, doctype = "", prologNodes = 0;
  function whitespace(required = false): void {
    const start = at;
    while (space(source[at])) at++;
    if (required && at === start) invalid("expected whitespace in DOCTYPE");
  }
  function name(): string {
    const start = at;
    while (at < source.length && !space(source[at]) && !"[]>\"'".includes(source[at]!)) at++;
    const value = source.slice(start, at);
    if (!validName(value)) invalid("invalid entity name");
    return value;
  }
  // Only a prolog DOCTYPE is admitted; declarations inside the root still fail XML parsing.
  while (at < source.length) {
    whitespace();
    let end: number;
    if (source.startsWith("<!--", at)) {
      end = source.indexOf("-->", at + 4);
      if (end < 0) invalid("unterminated comment");
      at = end + 3; prologNodes++;
    } else if (source.startsWith("<?", at)) {
      end = source.indexOf("?>", at + 2);
      if (end < 0) invalid("unterminated processing instruction");
      if (!(source.startsWith("<?xml", at) && space(source[at + 5]))) prologNodes++;
      at = end + 2;
    } else break;
    yield at;
  }
  const start = at;
  if (source.startsWith("<!DOCTYPE", at)) {
    at += 9; whitespace(true);
    const root = name();
    whitespace();
    doctype = `<!DOCTYPE ${root}`;
    if (source[at] === "[") {
      at++; doctype += " [\n";
      while (true) {
        whitespace();
        if (source[at] === "]") { at++; whitespace(); doctype += "]"; break; }
        if (!source.startsWith("<!ENTITY", at)) invalid("only internal general entity declarations are supported");
        at += 8; whitespace(true);
        const key = name(); whitespace(true);
        const quote = source[at++]!;
        if (quote !== "'" && quote !== '"') invalid("external and parameter entities are forbidden");
        const end = source.indexOf(quote, at);
        if (end < 0) invalid("unterminated entity declaration");
        const value = source.slice(at, end);
        if (value.includes("%")) invalid("parameter entities are forbidden");
        at = end + 1; whitespace();
        if (source[at++] !== ">") invalid("invalid entity declaration");
        yield value.length;
        const replacement = entityValue(value);
        if (!entities.has(key)) entities.set(key, replacement);
        if (entities.size > 1024) exceeded();
        doctype += `<!ENTITY ${key} "${value.split('"').join("&#34;")}">\n`;
        yield at - end + value.length;
      }
    }
    if (source[at++] !== ">") invalid("external DOCTYPE subsets are forbidden");
    doctype += ">";
  }
  let references = 0, length = 0;
  const output: string[] = [];
  let pending = "", admitted = 0;
  function append(text: string): void {
    length += text.length;
    if (length > entitySourceLimit) exceeded();
    if (length > admitted) {
      const next = Math.ceil(length / 4096) * 4096;
      reserve((next - admitted) * 16); admitted = next;
    }
    pending += text;
    if (pending.length >= 4096) { output.push(pending); pending = ""; }
  }
  function* expand(text: string, attribute = false, depth = 0): Generator<number, void, void> {
    if (depth > 20) exceeded();
    let tag = false, quote = "", balance = 0, closing = false;
    for (let pos = 0; pos < text.length;) {
      const first = pos;
      if (!attribute && !quote && (text.startsWith("<!--", pos) || text.startsWith("<![CDATA[", pos) || text.startsWith("<?", pos))) {
        const close = text.startsWith("<!--", pos) ? "-->" : text.startsWith("<?", pos) ? "?>" : "]]>";
        const end = text.indexOf(close, pos + 2);
        if (end < 0) invalid("unterminated XML markup");
        pos = end + close.length; append(text.slice(first, pos));
      } else if (text[pos] === "&") {
        if (tag && !quote) invalid("entity reference outside an XML value");
        const end = text.indexOf(";", pos + 1);
        if (end < 0) invalid("unterminated entity");
        const key = text.slice(pos + 1, end);
        const value = entities.get(key);
        if (value !== undefined && !["amp", "lt", "gt", "apos", "quot"].includes(key)) {
          if (++references > 10000) exceeded();
          yield* expand(value, attribute || !!quote, depth + 1);
        } else append(text.slice(pos, end + 1));
        pos = end + 1;
      } else {
        const c = text[pos++]!;
        if (attribute && c === "<") invalid("entity markup is forbidden in attributes");
        if (attribute && (c === '"' || c === "'")) append(c === '"' ? "&#34;" : "&#39;");
        else {
          append(c);
          if (!attribute) {
            if (quote) { if (c === quote) quote = ""; }
            else if (tag && (c === '"' || c === "'")) quote = c;
            else if (c === "<") { tag = true; closing = text[pos] === "/"; }
            else if (c === ">" && tag) {
              tag = false;
              if (closing) balance--;
              else if (text[pos - 2] !== "/") balance++;
              if (depth && balance < 0) invalid("unbalanced entity replacement");
            }
          }
        }
      }
      yield pos - first;
    }
    if (depth && (tag || quote || balance)) invalid("unbalanced entity replacement");
  }
  append(source.slice(0, start));
  yield* expand(source.slice(at));
  output.push(pending);
  return { text: output.join(""), doctype, prologNodes };
}

export async function expandXmlInput(input: AsyncIterable<string>, budget: XmlBudget, reserve: (bytes: number) => void) {
  const chunks: string[] = [];
  let length = 0;
  for await (const chunk of input) {
    length += chunk.length;
    if (length > entitySourceLimit) exceeded();
    reserve(chunk.length * 32 + 128);
    chunks.push(chunk);
  }
  const expansion = expandEntities(chunks.join(""), reserve);
  let next = expansion.next();
  while (!next.done) {
    const checkpoint = budget.tick(next.value); if (checkpoint) await checkpoint;
    next = expansion.next();
  }
  return next.value;
}
