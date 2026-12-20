/** Small arithmetic expressions for WAV packet sizes; no executable code or variables. */
export function parseMaxSize(input: string): number {
  let position = 0, operations = 0;
  function invalid(): never {
    throw new Error("-max_size requires an integer from 0 to 2147483647");
  }
  // Bound scanning, arithmetic work, and recursion independently.
  if (input.length > 1024) invalid();
  function skipSpace(): void {
    while (position < input.length && " \t\r\n\f\v".includes(input[position]!)) position++;
  }
  function operand(depth: number): number {
    if (depth > 32) invalid();
    skipSpace();
    const char = input[position];
    if (char === "+" || char === "-") {
      if (++operations > 128) invalid();
      position++;
      const value = operand(depth + 1);
      return char === "-" ? -value : value;
    }
    if (char === "(") {
      position++;
      const value = sum(depth + 1);
      skipSpace();
      if (input[position++] !== ")") invalid();
      return value;
    }
    const start = position;
    const hex = input.slice(start, start + 2).toLowerCase() === "0x";
    while (position < input.length) {
      const current = input[position]!;
      if (" \t\r\n\f\v()*/".includes(current)) break;
      if ((current === "+" || current === "-") &&
          (hex || position === start || !"eE".includes(input[position - 1]!))) break;
      position++;
    }
    if (position === start) invalid();
    let size = input.slice(start, position);
    const binary = size.endsWith("i");
    const suffix = size.at(binary ? -2 : -1);
    const exponent = hex ? 0 : "kMGTPEZY".indexOf(suffix === "K" ? "k" : suffix ?? "?") + 1;
    if (exponent > 0) size = size.slice(0, binary ? -2 : -1);
    const value = Number(size) * (binary ? 1024 : 1000) ** exponent;
    if (size === "" || !Number.isFinite(value)) invalid();
    return value;
  }
  function product(depth: number): number {
    let value = operand(depth);
    for (;;) {
      skipSpace();
      const operator = input[position];
      if (operator !== "*" && operator !== "/") return value;
      if (++operations > 128) invalid();
      position++;
      const right = operand(depth);
      value = operator === "*" ? value * right : value / right;
      if (!Number.isFinite(value)) invalid();
    }
  }
  function sum(depth: number): number {
    let value = product(depth);
    for (;;) {
      skipSpace();
      const operator = input[position];
      if (operator !== "+" && operator !== "-") return value;
      if (++operations > 128) invalid();
      position++;
      const right = product(depth);
      value = operator === "+" ? value + right : value - right;
      if (!Number.isFinite(value)) invalid();
    }
  }
  const value = sum(0);
  if (position !== input.length || !Number.isInteger(value) || value < 0 || value > 0x7fffffff) invalid();
  return value;
}
