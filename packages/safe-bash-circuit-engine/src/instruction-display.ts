/** Falstad instruction labels are range tables with bounded arithmetic substitutions. */
export function instructionText(source: string, value: number): string {
  for (const line of source.split("\n")) {
    const equal = line.indexOf("=");
    if (equal < 0) continue;
    const range = line.slice(0, equal).trim(), dash = range.indexOf("-", 1);
    const low = Number(dash < 0 ? range : range.slice(0, dash));
    const high = dash < 0 ? low : Number(range.slice(dash + 1));
    if (!range || !Number.isFinite(low) || !Number.isFinite(high) || value < low || value > high) continue;
    const text = line.slice(equal + 1).trimEnd();
    let result = "", start = 0;
    while (start < text.length) {
      const open = text.indexOf("{", start), close = text.indexOf("}", open + 1);
      if (open < 0 || close < 0) return result + text.slice(start);
      result += text.slice(start, open);
      try { result += String(instructionExpression(text.slice(open + 1, close), value)); }
      catch { result += text.slice(open, close + 1); }
      start = close + 1;
    }
    return result;
  }
  return String(value);
}

function instructionExpression(source: string, value: number): number {
  let cursor = 0;
  const space = (): void => { while (" \t\r\n".includes(source[cursor] ?? "\0")) cursor++; };
  const expression = (minimum = 0, depth = 0): number => {
    if (depth > 64) throw new Error("instruction expression depth limit exceeded");
    space(); let left: number;
    const character = source[cursor];
    if (character === "-" || character === "+") {
      cursor++; left = expression(7, depth + 1) * (character === "-" ? -1 : 1);
    } else if (character === "(") {
      cursor++; left = expression(0, depth + 1); space();
      if (source[cursor++] !== ")") throw new Error("missing instruction parenthesis");
    } else if (character === "a") { cursor++; left = value; }
    else {
      const start = cursor;
      while (source[cursor] && (source[cursor]! >= "0" && source[cursor]! <= "9" || source[cursor] === ".")) cursor++;
      left = Number(source.slice(start, cursor));
      if (start === cursor || !Number.isFinite(left)) throw new Error("invalid instruction expression");
    }
    while (true) {
      space(); const op = source.startsWith(">>", cursor) ? ">>" : source[cursor];
      const priority = op === "|" ? 1 : op === "&" ? 2 : op === ">>" ? 3 : op === "+" || op === "-" ? 4 : op === "*" || op === "/" ? 5 : op === "^" ? 6 : 0;
      if (!priority || priority < minimum) break;
      cursor += op!.length; const right = expression(priority + 1, depth + 1);
      left = op === "+" ? left + right : op === "-" ? left - right : op === "*" ? left * right : op === "/" ? left / right
        : op === "^" ? left ** right : op === "&" ? left & right : op === "|" ? left | right : left >> right;
    }
    return left;
  };
  const result = expression(); space();
  if (cursor !== source.length) throw new Error("unsupported instruction expression");
  return result;
}
