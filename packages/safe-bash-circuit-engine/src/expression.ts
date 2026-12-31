export type CircuitExpression = number | string | {
  readonly op: string;
  readonly args: readonly CircuitExpression[];
};

export interface ExpressionValue {
  readonly value: number;
  readonly gradient: ReadonlyMap<number, number>;
}

export function parseExpression(source: string): CircuitExpression {
  if (source.length > 4096) throw new Error("controlled expression length limit exceeded");
  let cursor = 0, nodes = 0;
  const space = (): void => { while (" \t\r\n".includes(source[cursor] ?? "\0")) cursor++; };
  const node = (op: string, args: CircuitExpression[]): CircuitExpression => {
    if (++nodes > 1024) throw new Error("controlled expression size limit exceeded");
    return Object.freeze({ op, args: Object.freeze(args) });
  };
  const expression = (minimum = 0, depth = 0): CircuitExpression => {
    if (depth > 64) throw new Error("controlled expression depth limit exceeded");
    space(); let left: CircuitExpression;
    const character = source[cursor];
    if (character === "+" || character === "-") {
      cursor++; const value = expression(3, depth + 1); left = character === "-" ? node("neg", [value]) : value;
    } else if (character === "(") {
      cursor++; left = expression(0, depth + 1); space();
      if (source[cursor++] !== ")") throw new Error("missing controlled expression parenthesis");
    } else if (character && (character >= "0" && character <= "9" || character === ".")) {
      const start = cursor;
      while (source[cursor] && (source[cursor]! >= "0" && source[cursor]! <= "9" || source[cursor] === ".")) cursor++;
      if (source[cursor]?.toLowerCase() === "e") {
        cursor++; if (source[cursor] === "+" || source[cursor] === "-") cursor++;
        while (source[cursor] && source[cursor]! >= "0" && source[cursor]! <= "9") cursor++;
      }
      left = Number(source.slice(start, cursor));
      if (!Number.isFinite(left)) throw new Error("invalid controlled expression number");
    } else if (character && (character >= "a" && character <= "z" || character >= "A" && character <= "Z" || character === "_")) {
      const start = cursor++;
      while (source[cursor] && (source[cursor]! >= "a" && source[cursor]! <= "z" || source[cursor]! >= "A" && source[cursor]! <= "Z" || source[cursor]! >= "0" && source[cursor]! <= "9" || source[cursor] === "_")) cursor++;
      const name = source.slice(start, cursor); space();
      if (source[cursor] !== "(") left = name;
      else {
        cursor++; const args: CircuitExpression[] = []; space();
        if (source[cursor] !== ")") while (true) {
          args.push(expression(0, depth + 1)); space();
          if (source[cursor] !== ",") break; cursor++;
        }
        if (source[cursor++] !== ")") throw new Error("missing controlled function parenthesis");
        left = node(name, args);
      }
    } else throw new Error("invalid controlled expression");
    while (true) {
      space(); const op = source[cursor], priority = op === "+" || op === "-" ? 1 : op === "*" || op === "/" ? 2 : 0;
      if (!priority || priority < minimum) break;
      cursor++; left = node(op!, [left, expression(priority + 1, depth + 1)]);
    }
    return left;
  };
  const result = expression(); space();
  if (cursor !== source.length) throw new Error("unsupported controlled expression syntax");
  const validate = (value: CircuitExpression, depth: number): void => {
    if (depth > 64) throw new Error("controlled expression depth limit exceeded");
    if (typeof value === "number") return;
    if (typeof value === "string") {
      if (!(value.length === 1 && value >= "a" && value <= "z") && !["timestep", "lastoutput", "pi"].includes(value))
        throw new Error(`unknown controlled expression variable '${value}'`);
      return;
    }
    if (["v", "i", "dvdt", "didt"].includes(value.op)) {
      if (value.args.length !== 1 || typeof value.args[0] !== "string") throw new Error("controlled reference requires one name");
      return;
    }
    const count = ["+", "-", "*", "/"].includes(value.op) ? 2 : ["neg", "abs", "sin", "cos", "step"].includes(value.op) ? 1 : value.op === "clamp" ? 3 : 0;
    if (value.op === "pwl" ? value.args.length < 5 || value.args.length % 2 !== 1 : !count || value.args.length !== count)
      throw new Error(`unsupported controlled function '${value.op}' or argument count`);
    for (const argument of value.args) validate(argument, depth + 1);
  };
  validate(result, 0); return result;
}

function combine(value: number, terms: readonly (readonly [ExpressionValue, number])[]): ExpressionValue {
  const gradient = new Map<number, number>();
  for (const [term, scale] of terms) for (const [index, derivative] of term.gradient)
    gradient.set(index, (gradient.get(index) ?? 0) + scale * derivative);
  if (!Number.isFinite(value) || [...gradient.values()].some(value => !Number.isFinite(value)))
    throw new Error("controlled expression numerical overflow");
  return { value, gradient };
}

function arithmetic(op: string, a: ExpressionValue, b: ExpressionValue): ExpressionValue {
  if (op === "+") return combine(a.value + b.value, [[a, 1], [b, 1]]);
  if (op === "-") return combine(a.value - b.value, [[a, 1], [b, -1]]);
  if (op === "*") return combine(a.value * b.value, [[a, b.value], [b, a.value]]);
  return combine(a.value / b.value, [[a, 1 / b.value], [b, -a.value / b.value ** 2]]);
}

export function evaluateExpression(expression: CircuitExpression, read: (name: string, reference?: string) => ExpressionValue): ExpressionValue {
  if (typeof expression === "number") return { value: expression, gradient: new Map() };
  if (typeof expression === "string") return expression === "pi" ? { value: Math.PI, gradient: new Map() } : read(expression);
  const { op, args } = expression;
  if (["v", "i", "dvdt", "didt"].includes(op)) return read(op, args[0] as string);
  const values = args.map(arg => evaluateExpression(arg, read)), a = values[0]!;
  if (["+", "-", "*", "/"].includes(op)) return arithmetic(op, a, values[1]!);
  if (op === "neg") return combine(-a.value, [[a, -1]]);
  if (op === "abs") return combine(Math.abs(a.value), [[a, a.value < 0 ? -1 : 1]]);
  if (op === "sin") return combine(Math.sin(a.value), [[a, Math.cos(a.value)]]);
  if (op === "cos") return combine(Math.cos(a.value), [[a, -Math.sin(a.value)]]);
  if (op === "step") return { value: a.value < 0 ? 0 : 1, gradient: new Map() };
  if (op === "clamp") return a.value < values[1]!.value ? values[1]! : a.value > values[2]!.value ? values[2]! : a;
  if (a.value <= values[1]!.value) return values[2]!;
  for (let index = 3; index < values.length; index += 2) {
    const low = values[index - 2]!, high = values[index]!;
    if (high.value <= low.value) throw new Error("controlled piecewise points must increase");
    if (a.value <= high.value) return arithmetic("+", values[index - 1]!, arithmetic("*",
      arithmetic("/", arithmetic("-", a, low), arithmetic("-", high, low)),
      arithmetic("-", values[index + 1]!, values[index - 1]!)));
  }
  return values.at(-1)!;
}
