export interface Element {
  name: string;
  attributes: Record<string, string>;
  children: (Element | string)[];
}
const space = (c: string) => c === " " || c === "\n" || c === "\t" || c === "\r";
/** Small XML parser preserving text and attribute entities verbatim. No DTD expansion. */
export function parseXml(source: string, onDoctype?: (start: number, end: number) => void): Element {
  const roots: Element[] = [];
  const stack: Element[] = [];
  let i = 0;
  const fail = (): never => {
    throw new SyntaxError(`Malformed XML at offset ${i}`);
  };
  const ws = () => {
    while (i < source.length && space(source[i]!)) i++;
  };
  const name = () => {
    const start = i;
    while (i < source.length && !space(source[i]!) && !"/=<>\"'".includes(source[i]!)) i++;
    if (i === start) fail();
    return source.slice(start, i);
  };
  while (i < source.length) {
    if (source[i] !== "<") {
      const start = i;
      while (i < source.length && source[i] !== "<") i++;
      if (stack.length) stack.at(-1)!.children.push(source.slice(start, i));
      else if (source.slice(start, i).trim()) fail();
      continue;
    }
    if (source.startsWith("<!--", i)) {
      const end = source.indexOf("-->", i + 4);
      if (end < 0) fail();
      i = end + 3;
      continue;
    }
    if (source.startsWith("<?", i)) {
      const end = source.indexOf("?>", i + 2);
      if (end < 0) fail();
      i = end + 2;
      continue;
    }
    if (source.startsWith("<![CDATA[", i)) {
      const end = source.indexOf("]]>", i + 9);
      if (end < 0 || !stack.length) fail();
      stack.at(-1)!.children.push(source.slice(i, end + 3));
      i = end + 3;
      continue;
    }
    if (source.startsWith("<!DOCTYPE", i)) {
      const start = i;
      let quote = "";
      let brackets = 0;
      i += 9;
      while (i < source.length) {
        const c = source[i++]!;
        if (quote) {
          if (c === quote) quote = "";
        } else if (c === '"' || c === "'") quote = c;
        else if (c === "[") brackets++;
        else if (c === "]") brackets--;
        else if (c === ">" && !brackets) break;
      }
      onDoctype?.(start, i);
      continue;
    }
    i++;
    if (source[i] === "/") {
      i++;
      const closing = name();
      ws();
      if (source[i++] !== ">" || stack.pop()?.name !== closing) fail();
      continue;
    }
    const element: Element = { name: name(), attributes: {}, children: [] };
    ws();
    while (i < source.length && source[i] !== ">" && source[i] !== "/") {
      const key = name();
      ws();
      if (source[i++] !== "=") fail();
      ws();
      const quote = source[i++];
      if (quote !== '"' && quote !== "'") fail();
      const start = i;
      while (i < source.length && source[i] !== quote) {
        if (source[i] === "<") fail();
        i++;
      }
      if (i === source.length || Object.hasOwn(element.attributes, key)) fail();
      element.attributes[key] = source.slice(start, i).split('"').join("&quot;");
      i++;
      ws();
    }
    if (stack.length) stack.at(-1)!.children.push(element);
    else roots.push(element);
    if (source[i] === "/") {
      i++;
      if (source[i++] !== ">") fail();
    } else {
      if (source[i++] !== ">") fail();
      stack.push(element);
      if (stack.length > 256) throw new RangeError("XML nesting exceeds 256");
    }
  }
  if (stack.length || roots.length !== 1) fail();
  return roots[0]!;
}
export function escapeXml(value: string): string {
  return value
    .split("&")
    .join("&amp;")
    .split("<")
    .join("&lt;")
    .split(">")
    .join("&gt;")
    .split('"')
    .join("&quot;");
}
export function hyperlink(content: string, attributes: Record<string, string>): string {
  const href = attributes.href ?? attributes.URL ?? attributes.url;
  if (!href || content.includes("<a ")) return content;
  return `<a href="${escapeXml(href)}"${attributes.target ? ` target="${escapeXml(attributes.target)}"` : ""}>${attributes.tooltip ? `<title>${escapeXml(attributes.tooltip)}</title>` : ""}${content}</a>`;
}
