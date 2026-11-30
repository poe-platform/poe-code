// Convert SQLite's JSON5 text to JSON without losing duplicate keys or number spelling.
export function canonicalizeJson(text: string, decode = false): string {
  let offset = 0;
  const fail = (): never => { throw new SyntaxError("stepping, malformed JSON"); };
  const space = (): void => {
    while (offset < text.length) {
      if (/\s/u.test(text[offset]!)) { offset++; continue; }
      if (text.startsWith("//", offset)) {
        offset += 2;
        while (offset < text.length && !"\r\n".includes(text[offset]!)) offset++;
      } else if (text.startsWith("/*", offset)) {
        const end = text.indexOf("*/", offset + 2);
        if (end < 0) fail();
        offset = end + 2;
      } else break;
    }
  };
  const string = (): string => {
    const quote = text[offset++];
    let value = '"';
    while (offset < text.length) {
      const char = text[offset++]!;
      if (char === quote) return value + '"';
      if (char === "\0") fail();
      if (char.charCodeAt(0) < 32) { value += JSON.stringify(char).slice(1, -1); continue; }
      if (char !== "\\") { value += char === '"' ? '\\"' : char; continue; }
      const escape = text[offset++];
      if (escape === "\n" || escape === "\r" || escape === "\u2028" || escape === "\u2029") {
        if (escape === "\r" && text[offset] === "\n") offset++;
        continue;
      }
      if (escape === "u" || escape === "x") {
        const length = escape === "u" ? 4 : 2;
        const hex = text.slice(offset, offset + length);
        if (hex.length !== length || !/^[0-9a-f]+$/i.test(hex)) fail();
        value += escape === "u" ? `\\u${hex}` : `\\u00${hex}`;
        offset += length;
      } else if (escape === "'") value += "'";
      else if (escape === "v") value += decode ? "\\u000b" : "\\u0009";
      else if (escape === "0" && !/[0-9]/.test(text[offset] ?? "")) value += "\\u0000";
      else if (escape !== undefined && '\\"/bfnrt'.includes(escape)) value += "\\" + escape;
      else fail();
    }
    return fail();
  };
  const value = (depth: number): string => {
    space();
    const char = text[offset];
    if (char === '"' || char === "'") return string();
    if (char === "{" || char === "[") {
      if (depth >= 1000) fail();
      offset++;
      const close = char === "{" ? "}" : "]";
      const entries: string[] = [];
      space();
      while (text[offset] !== close) {
        let key = "";
        if (char === "{") {
          if (text[offset] === '"' || text[offset] === "'") key = string();
          else {
            const start = offset;
            while (offset < text.length) {
              if (text.startsWith("\\u", offset) && /^[0-9a-f]{4}$/i.test(text.slice(offset + 2, offset + 6))) offset += 6;
              else if (/[$\w\u0080-\uffff]/u.test(text[offset]!) && !/\s/u.test(text[offset]!)) offset++;
              else break;
            }
            const name = text.slice(start, offset);
            if (!name || /^[0-9]/.test(name)) fail();
            key = '"' + name + '"';
          }
          space();
          if (text[offset++] !== ":") fail();
          key += ":";
        }
        entries.push(key + value(depth + 1));
        space();
        if (text[offset] === close) break;
        if (text[offset++] !== ",") fail();
        space();
      }
      offset++;
      return char + entries.join(",") + close;
    }
    const rest = text.slice(offset);
    const literal = /^(true|false|null)/.exec(rest);
    if (literal) { offset += literal[0].length; return literal[0]; }
    const special = /^[+-]?(?:infinity|inf|qnan|snan|nan)/i.exec(rest);
    if (special) {
      if (special[0].toLowerCase().includes("nan") && "+-".includes(special[0][0]!)) fail();
      offset += special[0].length;
      return special[0].toLowerCase().includes("nan") ? "null" : special[0][0] === "-" ? "-9e999" : "9e999";
    }
    const number = /^[+-]?(?:0[xX][0-9a-fA-F]+|(?:0|[1-9][0-9]*)(?:\.[0-9]*)?(?:[eE][+-]?[0-9]+)?|\.[0-9]+(?:[eE][+-]?[0-9]+)?)/.exec(rest);
    if (!number) return fail();
    offset += number[0].length;
    let result = number[0];
    if (/^[+-]?0[xX]/.test(result)) {
      const negative = result[0] === "-";
      result = (BigInt(result.replace(/^[+-]/, "")) * (negative ? -1n : 1n)).toString();
    } else {
      result = result.replace(/^\+/, "").replace(/^(-?)\./, "$10.").replace(/\.(?=[eE]|$)/, ".0");
    }
    return result;
  };
  const result = value(0);
  space();
  if (offset !== text.length) fail();
  return result;
}

// JSON numbers retain their token until they cross into SQL values.
export class JsonNumber extends Number {
  constructor(readonly source: string) { super(Number(source)); }
  get type(): "integer" | "real" {
    return this.source.includes(".") || this.source.includes("e") || this.source.includes("E") ? "real" : "integer";
  }
}

// SQLite objects are ordered member lists; paths address the first matching name.
export class JsonObject {
  constructor(readonly entries: [string, any][] = []) {}
  get(key: string): any { return this.entries.find(([name]) => name === key)?.[1]; }
  has(key: string): boolean { return this.entries.some(([name]) => name === key); }
  set(key: string, value: any): void {
    const entry = this.entries.find(([name]) => name === key);
    if (entry) entry[1] = value;
    else this.entries.push([key, value]);
  }
  delete(key: string): void {
    const index = this.entries.findIndex(([name]) => name === key);
    if (index !== -1) this.entries.splice(index, 1);
  }
}

export function parseSqlJson(text: string): any {
  const json = canonicalizeJson(text, true);
  let offset = 0;
  const string = (): string => {
    const start = offset++;
    while (json[offset] !== '"') offset += json[offset] === "\\" ? 2 : 1;
    return JSON.parse(json.slice(start, ++offset));
  };
  const value = (): any => {
    const char = json[offset];
    if (char === '"') return string();
    if (char === "[" || char === "{") {
      offset++;
      const result: any = char === "[" ? [] : new JsonObject();
      const close = char === "[" ? "]" : "}";
      while (json[offset] !== close) {
        if (char === "[") result.push(value());
        else {
          const key = string();
          offset++;
          result.entries.push([key, value()]);
        }
        if (json[offset] === ",") offset++;
      }
      offset++;
      return result;
    }
    const start = offset;
    while (offset < json.length && !",]}".includes(json[offset]!)) offset++;
    const token = json.slice(start, offset);
    if (token === "true") return true;
    if (token === "false") return false;
    if (token === "null") return null;
    return new JsonNumber(token);
  };
  return value();
}
