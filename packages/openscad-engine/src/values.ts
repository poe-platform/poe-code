import type { Expression, Parameter, Statement } from "./ast.js";
import { power } from "./math.js";

export interface ScadRange { kind: "range"; start: number; step: number; end: number }
export function *rangeValues(value: ScadRange): Generator<number> {
  if (!Number.isFinite(value.start) || !Number.isFinite(value.end) || Number.isNaN(value.step) || value.step === 0) return;
  if (value.step > 0 ? value.start > value.end : value.start < value.end) return;
  if (!Number.isFinite(value.step)) { yield value.start; return; }
  const intervals = (value.end - value.start) / value.step;
  // Permit one representable rounding step at the endpoint. A fixed
  // tolerance adds iterations to ranges whose endpoint is genuinely short.
  const rounded = new DataView(new ArrayBuffer(8));
  rounded.setFloat64(0, intervals === 0 ? 0 : intervals);
  rounded.setBigUint64(0, rounded.getBigUint64(0) + 1n);
  const count = intervals === Infinity ? Infinity : Math.floor(rounded.getFloat64(0)) + 1;
  for (let i = 0; i < count; i++) yield value.start + value.step * i;
}

export interface ScadFunction { kind: "function"; parameters: Parameter[]; body: Expression; scope: Scope; receiver?: ScadObject }
export interface ScadBuiltin { kind: "builtin"; name: string }
export interface ScadObject { kind: "object"; members: Map<string, ScadValue> }
export type ScadValue = undefined | boolean | number | string | ScadValue[] | ScadRange | ScadFunction | ScadBuiltin | ScadObject;

export interface ModuleDefinition {
  parameters: Parameter[];
  body: Statement;
  scope: Scope;
}

export interface Scope {
  parent?: Scope;
  dynamic?: Scope;
  values: Map<string, ScadValue>;
  functions: Map<string, ScadFunction>;
  modules: Map<string, ModuleDefinition>;
  children?: { statements: Statement[]; scope: Scope };
}

export function truth(value: ScadValue): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "number") return value !== 0;
  return Boolean(value);
}

export function valueType(value: ScadValue): string {
  if (value === undefined) return "undefined";
  if (Array.isArray(value)) return "vector";
  if (typeof value === "boolean") return "bool";
  return typeof value === "object" ? value.kind : typeof value;
}

export function compare(a: ScadValue, b: ScadValue): number | undefined {
  if (typeof a === "number" && typeof b === "number") return Number.isNaN(a) || Number.isNaN(b) ? undefined : a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  if (typeof a === "string" && typeof b === "string") {
    const left = [...a], right = [...b];
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      const difference = left[i]!.codePointAt(0)! - right[i]!.codePointAt(0)!;
      if (difference) return difference;
    }
    return left.length - right.length;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const difference = compare(a[i], b[i]);
      if (difference !== 0) return difference;
    }
    return a.length - b.length;
  }
  return a === undefined && b === undefined ? 0 : undefined;
}

export function equal(a: ScadValue, b: ScadValue): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, index) => equal(value, b[index]));
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    if (a.kind === "range" && b.kind === "range") return a.start === b.start && a.step === b.step && a.end === b.end;
    if (a.kind === "object" && b.kind === "object") return a.members.size === b.members.size && [...a.members].every(([name,value]) => b.members.has(name) && equal(value,b.members.get(name)));
    if (a.kind === "function" && b.kind === "function") return a.body === b.body && a.scope === b.scope && a.receiver === b.receiver;
  }
  return a === b;
}

export function objectMember(object: ScadObject, name: string, allocate: (count: number) => void): ScadValue {
  const value = object.members.get(name);
  if (value && typeof value === "object" && !Array.isArray(value) && value.kind === "function" && value.parameters.some(parameter => parameter.name === "this")) {
    allocate(1); return { ...value, receiver: object };
  }
  return value;
}

function numericVector(value: ScadValue): value is number[] {
  return Array.isArray(value) && value.every(item => typeof item === "number");
}

export function binary(operator: string, a: ScadValue, b: ScadValue, allocate: (count: number) => void): ScadValue {
  if (operator === "==") return equal(a, b);
  if (operator === "!=") return !equal(a, b);
  if (["<", "<=", ">", ">="].includes(operator)) {
    const difference = compare(a, b);
    if (difference === undefined) return typeof a === "number" && typeof b === "number" ? false : undefined;
    return operator === "<" ? difference < 0 : operator === "<=" ? difference <= 0 : operator === ">" ? difference > 0 : difference >= 0;
  }
  if (typeof a === "number" && typeof b === "number") {
    switch (operator) {
      case "+": return a + b;
      case "-": return a - b;
      case "*": return a * b;
      case "/": return a / b;
      case "%": return a % b;
      case "^": return power(a, b);
      case "&": case "|": case "<<": case ">>": {
        if (!Number.isFinite(a) || !Number.isFinite(b)) return undefined;
        const left = BigInt.asIntN(64, BigInt(Math.trunc(a)));
        const right = BigInt.asIntN(64, BigInt(Math.trunc(b)));
        if (operator === "&") return Number(left & right);
        if (operator === "|") return Number(left | right);
        if (b < 0 || b >= 64) return undefined;
        return Number(BigInt.asIntN(64, operator === "<<" ? left << right : left >> right));
      }
    }
  }
  if ((operator === "+" || operator === "-") && Array.isArray(a) && Array.isArray(b)) {
    const count = Math.min(a.length, b.length); allocate(count);
    return a.slice(0, count).map((item, index) => binary(operator, item, b[index], allocate));
  }
  if ((operator === "*" || operator === "/") && typeof a === "number" && Array.isArray(b)) {
    allocate(b.length); return b.map(item => binary(operator, a, item, allocate));
  }
  if ((operator === "*" || operator === "/") && Array.isArray(a) && typeof b === "number") {
    allocate(a.length); return a.map(item => binary(operator, item, b, allocate));
  }
  if (operator === "*" && Array.isArray(a) && Array.isArray(b)) {
    if (numericVector(a) && numericVector(b)) return a.length === b.length ? a.reduce((sum, value, index) => sum + value * b[index]!, 0) : undefined;
    if (a.every(numericVector)) { allocate(a.length); return a.map(row => binary("*", row, b, allocate)); }
    if (numericVector(a) && b.every(numericVector) && a.length === b.length) {
      const columns = b[0]?.length ?? 0;
      if (!b.every(row => row.length === columns)) return undefined;
      allocate(columns);
      return Array.from({ length: columns }, (_, column) => a.reduce((sum, value, row) => sum + value * b[row]![column]!, 0));
    }
  }
  return undefined;
}

function quoteString(value: string): string {
  return '"' + value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')
    .replaceAll("\n", "\\n").replaceAll("\r", "\\r").replaceAll("\t", "\\t") + '"';
}

export function formatValue(value: ScadValue, quoteStrings = true, consume?: (text: string) => void): string {
  const parts: string[] = [];
  function emit(text: string): void { consume?.(text); parts.push(text); }
  function visit(value: ScadValue, quote = true, escaped = false): void {
    if (value === undefined) { emit("undef"); return; }
    if (typeof value === "boolean") { emit(String(value)); return; }
    if (typeof value === "number") {
      if (Number.isNaN(value)) emit("nan");
      else if (!Number.isFinite(value)) emit(value < 0 ? "-inf" : "inf");
      else {
        const precise = value.toExponential(5), [mantissa, exponent] = precise.split("e");
        // Native display keeps six significant digits and uses fixed notation
        // only for rounded decimal exponents from -5 through 5.
        emit(Number(exponent) <= -6 || Number(exponent) >= 6
          ? String(Number(mantissa)) + "e" + exponent : String(Number(precise)));
      }
      return;
    }
    if (typeof value === "string") { emit(quote ? escaped ? quoteString(value) : `"${value}"` : value); return; }
    if (Array.isArray(value)) {
      emit("[");
      for (let i = 0; i < value.length; i++) { if (i) emit(", "); visit(value[i]); }
      emit("]"); return;
    }
    if (value.kind === "range") {
      emit("["); visit(value.start); emit(" : "); visit(value.step); emit(" : "); visit(value.end); emit("]"); return;
    }
    if (value.kind === "object") {
      emit("{ "); let index = 0;
      for (const [name, item] of value.members) {
        if (index++) emit(", ");
        // Native object display uses ASCII names, independently of source identifiers.
        const plain = [...name].every((character, i) => character >= "a" && character <= "z"
          || character >= "A" && character <= "Z" || character === "_"
          || (i === 0 ? character === "$" : character >= "0" && character <= "9"));
        emit((plain ? name : quoteString(name)) + " : "); visit(item, true, true);
      }
      emit(index ? " }" : "}"); return;
    }
    if (value.kind === "builtin") { emit(value.name); return; }
    emit("function(" + value.parameters.map(parameter => parameter.name + (parameter.value ? " = " + formatExpression(parameter.value) : "")).join(", ") + ") ");
    emit(formatExpression(value.body));
  }
  visit(value, quoteStrings);
  return parts.join("");
}

export function formatExpression(expression: Expression): string {
  switch (expression.kind) {
    case "literal": return typeof expression.value === "string" ? quoteString(expression.value) : formatValue(expression.value);
    case "identifier": return expression.name;
    case "vector": return "[" + expression.elements.map(formatExpression).join(", ") + "]";
    case "range": return "[" + formatExpression(expression.start) + " : " + (expression.step ? formatExpression(expression.step) + " : " : "") + formatExpression(expression.end) + "]";
    case "unary": return "(" + expression.operator + formatExpression(expression.operand) + ")";
    case "binary": return "(" + formatExpression(expression.left) + " " + expression.operator + " " + formatExpression(expression.right) + ")";
    case "conditional": return "(" + formatExpression(expression.condition) + " ? " + formatExpression(expression.then) + " : " + formatExpression(expression.otherwise) + ")";
    case "index": return formatExpression(expression.target) + "[" + formatExpression(expression.index) + "]";
    case "member": return formatExpression(expression.target) + "." + expression.name;
    case "function": return "function(" + expression.parameters.map(parameter => parameter.name + (parameter.value ? " = " + formatExpression(parameter.value) : "")).join(", ") + ") " + formatExpression(expression.body);
    case "invoke": case "prefix": {
      const name = expression.kind === "invoke" ? formatExpression(expression.callee) : expression.name;
      return name + "(" + expression.arguments.map(argument => (argument.name === undefined ? "" : argument.name + " = ") + formatExpression(argument.value)).join(", ") + ")"
        + (expression.kind === "prefix" && expression.body ? " " + formatExpression(expression.body) : "");
    }
    case "let": case "for": case "forC": {
      const binding = (value: { name?: string; value: Expression }) => (value.name === undefined ? "" : value.name + " = ") + formatExpression(value.value);
      return (expression.kind === "let" ? "let" : "for") + "(" + expression.bindings.map(binding).join(", ")
        + (expression.kind === "forC" ? "; " + formatExpression(expression.condition) + "; " + expression.updates.map(binding).join(", ") : "") + ") " + formatExpression(expression.body);
    }
    case "each": return "each " + formatExpression(expression.body);
    case "if": return "if(" + formatExpression(expression.condition) + ") " + formatExpression(expression.then) + (expression.otherwise ? " else " + formatExpression(expression.otherwise) : "");
  }
}
