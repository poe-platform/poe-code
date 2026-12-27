import { Budget, XanError } from "./budget.js";
import { arithmetic, cellText, decimalValue, numericResult } from "./cells.js";
import type { RecordRow } from "./csv.js";

export type Value = string | number | bigint | boolean | null | Date | Value[];
export type Evaluate = (row: RecordRow, column?: number) => Value;
export type FunctionResolver = (name: string, args: Evaluate[]) => Evaluate | undefined;
export interface Expression { name: string; evaluate: Evaluate }

export function truthy(value: Value): boolean {
  return Array.isArray(value) ? value.length > 0 : Boolean(value);
}

export function readStringLiteral(text: string, offset: number, budget: Budget): { value: string; offset: number } {
  const quote = text[offset++];
  let value = "";
  while (offset < text.length && text[offset] !== quote) {
    budget.work();
    let char = text[offset++]!;
    if (char === "\\") {
      const escaped = text[offset++];
      const escapes: Record<string, string> = { n: "\n", r: "\r", t: "\t", "0": "\0", "\\": "\\", "'": "'", '"': '"', "`": "`" };
      if (escaped === undefined || !Object.hasOwn(escapes, escaped)) throw new XanError("unsupported string escape");
      char = escapes[escaped]!;
    }
    value += char;
  }
  if (text[offset++] !== quote) throw new XanError("unclosed expression string");
  return { value, offset };
}

/** Shared, bounded Moonblade subset. Never executes host JavaScript or IO. */
export async function expressions(text: string, header: RecordRow | undefined, noHeaders: boolean, budget: Budget, currentColumn?: number, resolveFunction?: FunctionResolver): Promise<Expression[]> {
  budget.bound("maxSelectorBytes", await budget.textSize(text));
  budget.hold(text.length * 4);
  const headers = noHeaders ? [] : (header?.cells ?? []).map(cell => {
    budget.hold(cell.decoded.length * 2);
    return cellText(cell.decoded.view(), budget);
  });
  let offset = 0;
  let temporary = 0;
  let evaluationColumn = currentColumn;
  const withColumn = (evaluate: Evaluate): Evaluate => (row, selectedColumn) => {
    const previous = evaluationColumn;
    evaluationColumn = selectedColumn ?? currentColumn;
    try { return evaluate(row); }
    finally { evaluationColumn = previous; budget.release(temporary); temporary = 0; }
  };
  const hold = (bytes: number): void => { budget.hold(bytes); temporary += bytes; };
  const space = (): void => { while (" \t\r\n".includes(text[offset] ?? "\0")) { offset++; budget.work(); } };
  const identifier = (): string => {
    const start = offset;
    while (offset < text.length) {
      const c = text.charCodeAt(offset);
      if (!(c >= 65 && c <= 90 || c >= 97 && c <= 122 || c === 95 || offset > start && c >= 48 && c <= 57)) break;
      offset++; budget.work();
    }
    return text.slice(start, offset);
  };
  const numeric = (value: Value): number | bigint => {
    const number = value instanceof Date ? value.getTime() : typeof value === "number" || typeof value === "bigint" ? value : typeof value === "string" ? decimalValue(value, budget) : undefined;
    if (number === undefined || typeof number === "number" && !Number.isFinite(number)) throw new XanError("expression requires a finite number");
    return number;
  };
  const string = (value: Value): string => {
    if (value === null) return "";
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") return String(value);
    throw new XanError("expression requires a scalar string");
  };
  const column = (name: Value, nth: Value = 0): number => {
    let position = -1;
    if (typeof name === "number" || typeof name === "bigint") position = name < 0 ? (header?.width ?? 0) + Number(name) : Number(name);
    else if (typeof name === "string" && !noHeaders) {
      let occurrence = Number(numeric(nth));
      if (!Number.isSafeInteger(occurrence) || occurrence < 0) throw new XanError("invalid column occurrence");
      for (let i = 0; i < (header?.width ?? 0); i++) {
        budget.work();
        if (headers[i] === name && occurrence-- === 0) { position = i; break; }
      }
    }
    if (!Number.isSafeInteger(position) || position < 0 || position >= (header?.width ?? 0)) throw new XanError(`unknown expression column: ${String(name)}`);
    return position;
  };
  const read = (row: RecordRow, position: number): string => {
    const bytes = row.cells[position]!.decoded.view();
    hold(bytes.length * 2);
    return cellText(bytes, budget);
  };
  const sequence = (value: Value): Value[] => {
    if (Array.isArray(value)) return value;
    if (typeof value !== "string") throw new XanError("expression requires a string or list");
    budget.work(value.length); hold(value.length * 32);
    return [...value];
  };
  const get = (value: Value, index: Value): Value => {
    const items = sequence(value), position = Number(numeric(index));
    if (!Number.isSafeInteger(position)) throw new XanError("index must be an integer");
    return items.at(position) ?? null;
  };
  const equal = (a: Value, b: Value): boolean => {
    budget.work();
    if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => equal(item, b[i]!));
    const left = string(a), right = string(b);
    budget.work(left.length + right.length);
    return left === right;
  };
  const contains = (target: Value, item: Value): boolean => {
    if (Array.isArray(target)) return target.some(value => equal(value, item));
    const source = string(target), needle = string(item);
    budget.work(source.length * Math.max(1, needle.length));
    return source.includes(needle);
  };
  const date = (value: Value): Date => {
    if (value instanceof Date) return value;
    const source = string(value);
    budget.work(source.length);
    if (source.length !== 10 || source[4] !== '-' || source[7] !== '-' || [...source].some((c, i) => i !== 4 && i !== 7 && (c < '0' || c > '9'))) throw new XanError("date requires an ISO YYYY-MM-DD value");
    const parsed = new Date(source + 'T00:00:00.000Z');
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== source) throw new XanError("invalid date");
    hold(32);
    return parsed;
  };
  const functions: Record<string, { min: number; max: number; call: (args: Value[]) => Value }> = {
    upper: { min: 1, max: 1, call: ([a]) => { const s = string(a!); budget.work(s.length); hold(s.length * 6); return s.toUpperCase(); } },
    lower: { min: 1, max: 1, call: ([a]) => { const s = string(a!); budget.work(s.length); hold(s.length * 6); return s.toLowerCase(); } },
    trim: { min: 1, max: 1, call: ([a]) => {
      const s = string(a!); budget.work(s.length); hold(s.length * 2);
      // Rust str::trim uses Unicode White_Space, unlike JavaScript trim.
      const whitespace = /\p{White_Space}/u;
      let start = 0, end = s.length;
      while (start < end && whitespace.test(s[start]!)) start++;
      while (end > start && whitespace.test(s[end - 1]!)) end--;
      return s.slice(start, end);
    } },
    len: { min: 1, max: 1, call: ([a]) => BigInt(sequence(a!).length) },
    abs: { min: 1, max: 1, call: ([a]) => { const n = numeric(a!); return numericResult(n < 0 ? -n : n); } },
    sqrt: { min: 1, max: 1, call: ([a]) => numeric(Math.sqrt(Number(numeric(a!)))) },
    ceil: { min: 1, max: 1, call: ([a]) => { const n = numeric(a!); return typeof n === "bigint" ? n : Math.ceil(n); } },
    floor: { min: 1, max: 1, call: ([a]) => { const n = numeric(a!); return typeof n === "bigint" ? n : Math.floor(n); } },
    round: { min: 1, max: 2, call: ([a, places]) => {
      const n = numeric(a!), precision = places === undefined ? 0 : Number(numeric(places));
      if (typeof n === "bigint" && precision >= 0) return n;
      const factor = 10 ** precision;
      return numeric(Math.round(Number(n) * factor) / factor);
    } },
    not: { min: 1, max: 1, call: ([a]) => !truthy(a!) },
    contains: { min: 2, max: 2, call: ([a, b]) => contains(a!, b!) },
    get: { min: 2, max: 3, call: ([a, b, fallback]) => get(a!, b!) ?? fallback ?? null },
    split: { min: 2, max: 2, call: ([a, b]) => {
      const source = string(a!), separator = string(b!);
      budget.work(source.length * Math.max(1, separator.length)); hold((source.length + 1) * 40);
      return separator ? source.split(separator) : [...source];
    } },
    date: { min: 1, max: 1, call: ([a]) => date(a!) },
    year: { min: 1, max: 1, call: ([a]) => date(a!).toISOString().slice(0, 4) },
    month: { min: 1, max: 1, call: ([a]) => date(a!).toISOString().slice(5, 7) },
  };
  const operators: Record<string, number> = { or: 0, '||': 0, and: 1, '&&': 1, '==': 2, '!=': 2, '<': 2, '<=': 2, '>': 2, '>=': 2, eq: 2, ne: 2, lt: 2, le: 2, gt: 2, ge: 2, in: 2, 'not in': 2, '+': 3, '-': 3, '*': 4, '/': 4, '%': 4 };
  const parse = (minimum: number, depth: number): Evaluate => {
    budget.bound("maxSelectorDepth", depth);
    if (depth > 128) throw new XanError("expression nesting is too deep");
    budget.add("maxSelectorNodes", 1); budget.hold(64); space();
    let left: Evaluate;
    const char = text[offset];
    const signedLiteral = (char === '+' || char === '-') && '0123456789.'.includes(text[offset + 1] ?? '\0');
    const argumentsUntil = (closing: string): Evaluate[] => {
      const args: Evaluate[] = []; space();
      if (text[offset] !== closing) for (;;) {
        args.push(parse(0, depth + 1)); space();
        if (text[offset] !== ',') break;
        offset++;
      }
      if (text[offset++] !== closing) throw new XanError(`expected closing ${closing}`);
      return args;
    };
    if (!signedLiteral && (char === "+" || char === "-" || char === '!')) {
      offset++; const inner = parse(5, depth + 1);
      left = row => {
        if (char === '!') return !truthy(inner(row));
        const n = numeric(inner(row));
        return numericResult(char === '-' ? -n : n);
      };
    } else if (char === "(") {
      offset++; left = parse(0, depth + 1); space();
      if (text[offset++] !== ")") throw new XanError("expected closing parenthesis");
    } else if (char === '[') {
      offset++; const items = argumentsUntil(']');
      left = row => { hold(items.length * 16); return items.map(item => item(row)); };
    } else if (char === "'" || char === '"' || char === '`') {
      const literal = readStringLiteral(text, offset, budget);
      offset = literal.offset;
      left = () => literal.value;
    } else if (signedLiteral || char !== undefined && (char >= "0" && char <= "9" || char === ".")) {
      const start = offset;
      if (signedLiteral) offset++;
      while (offset < text.length && "0123456789.eE".includes(text[offset]!)) {
        const previous = text[offset++]; budget.work();
        if ((previous === "e" || previous === "E") && (text[offset] === "+" || text[offset] === "-")) offset++;
      }
      const value = decimalValue(text.slice(start, offset), budget);
      if (value === undefined) throw new XanError("invalid expression number");
      left = () => value;
    } else {
      const name = identifier();
      if (!name) throw new XanError("expected expression");
      space();
      if (text[offset] === "(") {
        offset++; space();
        if (name === 'count' && text[offset] === '*') { offset++; space(); }
        const args = argumentsUntil(')');
        const resolved = resolveFunction?.(name, args.map(withColumn));
        if (resolved) left = row => resolved(row, evaluationColumn);
        else if (name === 'col_index' && args.length === 0) left = () => BigInt(evaluationColumn ?? 0);
        else if (name === 'col') {
          if (args.length < 1 || args.length > 2) throw new XanError('col expects one or two arguments');
          left = row => read(row, column(args[0]!(row), args[1]?.(row) ?? 0));
        } else {
          const fn = Object.hasOwn(functions, name) ? functions[name]! : undefined;
          if (!fn) throw new XanError(`unknown expression function: ${name}`);
          if (args.length < fn.min || args.length > fn.max) throw new XanError(`invalid argument count for ${name}`);
          left = row => fn.call(args.map(arg => arg(row)));
        }
      } else if (name === 'true' || name === 'false' || name === 'null') left = () => name === 'null' ? null : name === 'true';
      else if (name === '_') left = row => {
        if (evaluationColumn === undefined) throw new XanError('no current expression column');
        return read(row, evaluationColumn);
      };
      else {
        const position = column(name);
        left = row => read(row, position);
      }
    }
    let chainDepth = depth;
    while (true) {
      space();
      const start = offset;
      if (text[offset] === '[') {
        budget.bound('maxSelectorDepth', ++chainDepth);
        if (chainDepth > 128) throw new XanError('expression nesting is too deep');
        offset++; const index = parse(0, depth + 1); space();
        if (text[offset++] !== ']') throw new XanError('expected closing ]');
        const previous = left;
        left = row => get(previous(row), index(row));
        continue;
      }
      let operator = identifier();
      if (operator === 'not') {
        space();
        if (identifier() !== 'in') throw new XanError('expected in after not');
        operator = 'not in';
      }
      if (!operator) {
        operator = text.slice(offset, offset + 2);
        if (!Object.hasOwn(operators, operator)) operator = text[offset] ?? '';
        offset += operator.length;
      }
      const precedence = Object.hasOwn(operators, operator) ? operators[operator]! : -1;
      if (precedence < minimum) { offset = start; break; }
      budget.bound("maxSelectorDepth", ++chainDepth);
      if (chainDepth > 128) throw new XanError("expression nesting is too deep");
      const right = parse(precedence + 1, depth + 1), previous = left;
      left = row => {
        budget.work();
        const a = previous(row);
        if (operator === 'and' || operator === '&&') return truthy(a) ? right(row) : a;
        if (operator === 'or' || operator === '||') return truthy(a) ? a : right(row);
        const b = right(row);
        if (operator === 'in' || operator === 'not in') return contains(b, a) === (operator === 'in');
        if (operator === 'eq' || operator === 'ne') return equal(a, b) === (operator === 'eq');
        if (['lt', 'le', 'gt', 'ge'].includes(operator)) {
          const x = string(a), y = string(b); budget.work(x.length + y.length);
          return operator === 'lt' ? x < y : operator === 'le' ? x <= y : operator === 'gt' ? x > y : x >= y;
        }
        const x = numeric(a), y = numeric(b);
        if (operator === '==') return x <= y && x >= y;
        if (operator === '!=') return x < y || x > y;
        if (operator === '<') return x < y;
        if (operator === '<=') return x <= y;
        if (operator === '>') return x > y;
        if (operator === '>=') return x >= y;
        return arithmetic(x, y, operator);
      };
    }
    const evaluate = left;
    return row => { budget.work(); return evaluate(row); };
  };
  const result: Expression[] = [];
  for (;;) {
    space(); const start = offset;
    const evaluate = parse(0, 1);
    let name = text.slice(start, offset).trim();
    if (text.slice(offset, offset + 2).toLowerCase() === "as" && " \t\r\n".includes(text[offset + 2] ?? "\0")) {
      offset += 2; space();
      const quote = text[offset];
      if (quote === '"' || quote === "'") {
        const start = ++offset;
        while (offset < text.length && text[offset] !== quote) { offset++; budget.work(); }
        name = text.slice(start, offset);
        if (text[offset++] !== quote) throw new XanError("unclosed expression alias");
      } else name = identifier();
      if (!name) throw new XanError("expected expression alias");
      space();
    }
    budget.bound("maxSelectedColumns", result.length + 1);
    budget.hold(64); result.push({ name, evaluate: withColumn(evaluate) });
    const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
    if (offset === text.length) break;
    if (text[offset++] !== ",") throw new XanError("unexpected expression syntax");
  }
  return result;
}
