export interface FilterExpression {
  atom: number | string | { name: string; args: FilterExpression[] } | { expression: FilterExpression; sign: number };
  sign: number;
  powers: FilterExpression[];
  operations: { operator: string; right: FilterExpression }[];
}

// The tree belongs to its caller; there is no process-wide expression cache.
export function* compileFilterExpressionSteps(expression: string, filter: string): Generator<void, FilterExpression> {
  let offset = 0;
  let work = 0;
  let source = "";
  // FFmpeg removes ASCII whitespace even inside tokens.
  for (const character of expression) {
    if (++work % 4096 === 0) yield;
    if (character !== " " && !(character >= "\t" && character <= "\r")) source += character;
  }
  function* parse(minPrecedence = 0, depth = 0): Generator<void, FilterExpression> {
    if (++work % 1024 === 0) yield;
    if (depth > 64) throw new Error(`${filter}: expression is too deeply nested`);
    let atom: FilterExpression["atom"];
    let sign = 1;
    if (source[offset] === "+" || source[offset] === "-") {
      sign = source[offset++] === "-" ? -1 : 1;
    }
    const first = source[offset];
    if (first === "+" || first === "-") {
      offset++;
      if (source[offset] === "+" || source[offset] === "-") throw new Error(`${filter}: invalid expression`);
      atom = { expression: yield* parse(3, depth + 1), sign: first === "-" ? -1 : 1 };
    } else if (first === "(") {
      offset++;
      atom = { expression: yield* parse(0, depth + 1), sign: 1 };
      if (source[offset++] !== ")") throw new Error(`${filter}: invalid expression`);
    } else if (first && ((first >= "a" && first <= "z") || (first >= "A" && first <= "Z") || first === "_")) {
      const start = offset++;
      while (offset < source.length) {
        const c = source[offset]!;
        if ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c === "_") offset++;
        else break;
      }
      const name = source.slice(start, offset);
      if (source[offset] === "(") {
        offset++;
        const args = [yield* parse(0, depth + 1)];
        while (source[offset] === ",") {
          offset++;
          args.push(yield* parse(0, depth + 1));
        }
        if (source[offset++] !== ")") throw new Error(`${filter}: invalid expression`);
        atom = { name, args };
      } else atom = name;
    } else {
      let value: number;
      const start = offset;
      const hexadecimal = source[offset] === "0" && (source[offset + 1] === "x" || source[offset + 1] === "X");
      if (hexadecimal) offset += 2;
      const digitsStart = offset;
      while (offset < source.length) {
        const c = source[offset]!;
        if ((c >= "0" && c <= "9") || (hexadecimal
          ? (c >= "a" && c <= "f") || (c >= "A" && c <= "F")
          : c === ".")) offset++;
        else break;
      }
      if (digitsStart === offset) throw new Error(`${filter}: invalid or unsupported expression`);
      if (!hexadecimal && (source[offset] === "e" || source[offset] === "E")) {
        let end = offset + 1;
        if (source[end] === "+" || source[end] === "-") end++;
        const digits = end;
        while (source[end] && source[end]! >= "0" && source[end]! <= "9") end++;
        if (end > digits) offset = end;
      }
      value = Number(source.slice(start, offset));
      if (Number.isNaN(value)) throw new Error(`${filter}: invalid or unsupported expression`);
      // The dB suffix belongs to the signed numeric literal, not the expression.
      if (source.startsWith("dB", offset)) {
        value = 10 ** (sign * value / 20);
        sign = 1;
        offset += 2;
      } else {
        const exponents: Record<string, number> = { y: -24, z: -21, a: -18, f: -15, p: -12, n: -9, u: -6, m: -3, c: -2, d: -1, h: 2, k: 3, K: 3, M: 6, G: 9, T: 12, P: 15, E: 18, Z: 21, Y: 24 };
        const exponent = exponents[source[offset]!];
        if (exponent !== undefined) {
          offset++;
          if (source[offset] === "i") {
            value *= 2 ** (exponent / 0.3);
            offset++;
          } else value *= 10 ** exponent;
        }
        if (source[offset] === "B") {
          value *= 8;
          offset++;
        }
      }
      atom = value;
    }
    const powers: FilterExpression[] = [];
    // FFmpeg groups powers left to right, before the leading sign.
    while (minPrecedence <= 3 && source[offset] === "^") {
      offset++;
      powers.push(yield* parse(4, depth + 1));
    }
    const operations: FilterExpression["operations"] = [];
    for (;;) {
      const operator = source[offset];
      const precedence = operator === ";" ? 0 : operator === "+" || operator === "-" ? 1 : operator === "*" || operator === "/" ? 2 : -1;
      if (precedence < minPrecedence) break;
      offset++;
      operations.push({ operator: operator!, right: yield* parse(precedence + 1, depth + 1) });
    }
    return { atom, sign, powers, operations };
  }
  const result = yield* parse();
  if (offset !== source.length) throw new Error(`${filter}: invalid or unsupported expression`);
  return result;
}
