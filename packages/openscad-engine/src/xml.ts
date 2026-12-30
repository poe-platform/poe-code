import type { GeometryBudget } from "./geometry-budget.js";

export interface XmlElement { name: string; attributes: Record<string, string>; children: XmlElement[]; text: string }

function entities(text: string): string {
  let result = "", position = 0;
  for (;;) {
    const start = text.indexOf("&", position);
    if (start < 0) return result + text.slice(position);
    result += text.slice(position, start);
    const end = text.indexOf(";", start);
    if (end < 0) throw new TypeError("Unterminated XML entity");
    const name = text.slice(start + 1, end);
    const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    if (Object.hasOwn(named, name)) result += named[name];
    else if (name.startsWith("#")) {
      const hex = name[1] === "x", digits = name.slice(hex ? 2 : 1);
      if (!digits || [...digits].some(character => !(hex ? "0123456789abcdefABCDEF" : "0123456789").includes(character))) throw new TypeError("Invalid XML character entity");
      const point = Number.parseInt(digits, hex ? 16 : 10);
      if (point < 1 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) throw new TypeError("Invalid XML character entity");
      result += String.fromCodePoint(point);
    } else throw new TypeError(`Unsupported XML entity: ${name}`);
    position = end + 1;
  }
}

/** No DTD evaluation, external resources, or executable document content. */
export function* parseXml(source: string, budget: GeometryBudget): Generator<void, XmlElement> {
  if (budget.step(source.length)) yield;
  const document: XmlElement = { name: "", attributes: {}, children: [], text: "" }, stack = [document];
  let position = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  const whitespace = (): void => { while (position < source.length && " \t\r\n".includes(source[position]!)) position++; };
  const name = (): string => {
    const start = position;
    while (position < source.length && !" \t\r\n/=>?<'\"".includes(source[position]!)) position++;
    if (position === start) throw new TypeError("Expected XML name");
    return source.slice(start, position);
  };
  while (position < source.length) {
    if (budget.step()) yield;
    const current = stack.at(-1)!;
    if (source[position] !== "<") {
      const end = source.indexOf("<", position), next = end < 0 ? source.length : end;
      current.text += entities(source.slice(position, next)); position = next; continue;
    }
    if (source.startsWith("<!--", position) || source.startsWith("<?", position) || source.startsWith("<![CDATA[", position)) {
      const cdata = source.startsWith("<![CDATA[", position), instruction = source.startsWith("<?", position);
      const close = cdata ? "]]>" : instruction ? "?>" : "-->", start = position + (cdata ? 9 : instruction ? 2 : 4), end = source.indexOf(close, start);
      if (end < 0) throw new TypeError("Unterminated XML section");
      if (cdata) current.text += source.slice(start, end);
      position = end + close.length; continue;
    }
    if (source.startsWith("<!DOCTYPE", position)) {
      position += 9;
      let quote = "", brackets = 0, closed = false;
      while (position < source.length) {
        const character = source[position++]!;
        if (quote) { if (character === quote) quote = ""; }
        else if (character === '"' || character === "'") quote = character;
        else if (character === "[") brackets++;
        else if (character === "]") brackets--;
        else if (character === ">" && brackets === 0) { closed = true; break; }
      }
      if (!closed) throw new TypeError("Unterminated XML document declaration");
      continue;
    }
    position++;
    if (source[position] === "/") {
      position++; const closing = name(); whitespace();
      if (source[position++] !== ">" || stack.length === 1 || current.name !== closing) throw new TypeError("Mismatched XML closing tag");
      stack.pop(); continue;
    }
    budget.allocate(1, 0);
    const element: XmlElement = { name: name(), attributes: Object.create(null) as Record<string, string>, children: [], text: "" };
    whitespace();
    while (position < source.length && source[position] !== ">" && source[position] !== "/") {
      budget.allocate(1, 0); const attribute = name(); whitespace();
      if (source[position++] !== "=") throw new TypeError("Expected XML attribute value");
      whitespace(); const quote = source[position++];
      if (quote !== '"' && quote !== "'") throw new TypeError("XML attributes must be quoted");
      const end = source.indexOf(quote, position);
      if (end < 0 || Object.hasOwn(element.attributes, attribute)) throw new TypeError("Invalid XML attribute");
      element.attributes[attribute] = entities(source.slice(position, end)); position = end + 1; whitespace();
    }
    const empty = source[position] === "/";
    if (empty) position++;
    if (source[position++] !== ">") throw new TypeError("Unterminated XML element");
    current.children.push(element);
    if (!empty) { if (stack.length >= 512) throw new RangeError("XML depth limit exceeded"); stack.push(element); }
  }
  if (stack.length !== 1 || document.children.length !== 1 || document.text.trim()) throw new TypeError("Invalid XML document");
  return document.children[0]!;
}
