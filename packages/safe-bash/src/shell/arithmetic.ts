import { PublicDiagnostic } from "../diagnostics.js";
import { concatShellValues, shellValueBytes, shellValueFromBytes, type ShellValue, type ValueAllocation } from "../contracts/value.js";
import { ShellSyntaxError } from "./types.js";
import { ParseBudget } from "./parse-budget.js";

export type Arithmetic = (
  | { kind: "literal"; value: bigint }
  | { kind: "name"; name: string; subscript?: string }
  | { kind: "unary"; operator: string; operand: Arithmetic; postfix: boolean }
  | { kind: "binary"; operator: string; left: Arithmetic; right: Arithmetic }
  | { kind: "conditional"; condition: Arithmetic; yes: Arithmetic; no: Arithmetic }
  | { kind: "invalid-write"; operand: Arithmetic; reason: string; offset: number }
) & { start?: number; invalidWrite?: { reason: string; offset: number } };

export interface ArithmeticProgram {
  readonly source: string;
  readonly tree?: Arithmetic;
  readonly error?: ShellSyntaxError;
  readonly completed?: Arithmetic;
  readonly hasSubscript?: boolean;
  readonly hasMutation?: boolean;
}

class ArithmeticFailure extends Error {
  constructor(message: string, readonly offset: number) { super(message); }
}

class ArithmeticConstantError extends ShellSyntaxError {
  constructor(reason: string, offset: number, readonly token: string) { super(reason, offset); }
}

export class ArithmeticDiagnostic extends PublicDiagnostic {
  constructor(readonly source: string, readonly reason: string, readonly tokenStart: number,
    readonly operandEnd = source.length, readonly token?: string) {
    super(`${source.slice(0, operandEnd).trimStart()}: ${reason} (error token is "${token ?? source.slice(tokenStart)}")`);
  }

  withBytes(value: ShellValue, allocation?: ValueAllocation): ShellValue {
    const bytes = shellValueBytes(value, allocation);
    // Arithmetic offsets address decoded UTF-16. Map them to original bytes,
    // consuming malformed UTF-8 prefixes just as TextDecoder does.
    const byteOffset = (offset: number): number => {
      let position = 0;
      for (let units = 0; units < offset && position < bytes.length;) {
        const first = bytes[position]!;
        const width = first >= 0xc2 && first <= 0xdf ? 2 : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 1;
        let consumed = 1;
        while (consumed < width && position + consumed < bytes.length) {
          const next = bytes[position + consumed]!;
          if (next < 0x80 || next > 0xbf || consumed === 1 && (
            first === 0xe0 && next < 0xa0 || first === 0xed && next >= 0xa0 ||
            first === 0xf0 && next < 0x90 || first === 0xf4 && next >= 0x90)) break;
          consumed++;
        }
        position += consumed;
        units += width === 4 && consumed === width ? 2 : 1;
      }
      return position;
    };
    const operand = this.source.slice(0, this.operandEnd);
    return concatShellValues([
      shellValueFromBytes(bytes.subarray(byteOffset(operand.length - operand.trimStart().length), byteOffset(this.operandEnd)), allocation),
      `: ${this.reason} (error token is "`,
      this.token ?? shellValueFromBytes(bytes.subarray(byteOffset(this.tokenStart)), allocation),
      '")',
    ], allocation);
  }
}

const preparedArithmeticCache = new Map<string, { program: ArithmeticProgram; units: number; depth: number }>();
const preparedArithmeticSources: string[] = [];
let preparedArithmeticReplacement = 1;
const variableArithmeticCache = new Map<string, { tree: Arithmetic; units: number; depth: number }>();

let lastParsedSyntaxDepth = 0;
let lastParsedHasSubscript = false;
let lastParsedHasMutation = false;
let lastParsedCompleted: Arithmetic | undefined;

export function fastDecimalLiteral(text: string | undefined, budget: ParseBudget): bigint | undefined {
  if (text === undefined || text === "0") { budget.admit(2); return 0n; }
  if (text === "") { budget.admit(1); return 0n; }
  const len = text.length;
  // A signed 64-bit counter needs at most 20 characters, including its sign.
  if (len > 20) return undefined;
  let start = 0;
  let negative = false;
  if (text.charCodeAt(0) === 45 || text.charCodeAt(0) === 43) {
    if (len === 1) return undefined;
    if (budget.maxSyntaxDepth < 2) return undefined;
    if (text === "-0" || text === "+0") { budget.admit(4); return 0n; }
    negative = text.charCodeAt(0) === 45;
    start = 1;
  }
  const first = text.charCodeAt(start);
  if (first < 49 || first > 57) return undefined;
  let num = first - 48;
  for (let i = start + 1; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code < 48 || code > 57) return undefined;
    num = num * 10 + (code - 48);
  }
  budget.admit(start ? 4 : 2);
  if (!Number.isSafeInteger(num)) return BigInt.asIntN(64, BigInt(text));
  return BigInt(negative ? -num : num);
}

export function prepareArithmetic(source: string, budget = new ParseBudget()): ArithmeticProgram {
  if (source.length <= 256) {
    const cached = preparedArithmeticCache.get(source);
    // Reparse below the recorded depth to preserve cold diagnostics and admission.
    if (cached && cached.depth <= budget.maxSyntaxDepth) {
      budget.admit(cached.units);
      return cached.program;
    }
    // Copy before parsing so cached sources and tokens cannot retain a parent script.
    source = source.split("").join("");
  }
  const startUnits = budget.admittedUnits;
  budget.admit();
  try {
    const tree = parseArithmetic(source, 0, budget);
    const units = budget.admittedUnits - startUnits;
    const program: ArithmeticProgram = { source, tree, hasSubscript: lastParsedHasSubscript, hasMutation: lastParsedHasMutation };
    cachePreparedArithmetic(program, units, lastParsedSyntaxDepth);
    return program;
  }
  catch (error) {
    if (!(error instanceof ShellSyntaxError) || /nesting/u.test(error.reason)) throw error;
    budget.admit();
    const units = budget.admittedUnits - startUnits;
    const program: ArithmeticProgram = lastParsedCompleted ? { source, error, completed: lastParsedCompleted } : { source, error };
    cachePreparedArithmetic(program, units, lastParsedSyntaxDepth);
    return program;
  }
}

function cachePreparedArithmetic(program: ArithmeticProgram, units: number, depth: number): void {
  const source = program.source;
  if (source.length > 256) return;
  let slot = preparedArithmeticSources.length;
  if (slot === 64) {
    // Xorshift replacement avoids FIFO's all-miss cycles without pinning stale entries.
    preparedArithmeticReplacement ^= preparedArithmeticReplacement << 13;
    preparedArithmeticReplacement ^= preparedArithmeticReplacement >>> 17;
    preparedArithmeticReplacement ^= preparedArithmeticReplacement << 5;
    slot = (preparedArithmeticReplacement >>> 0) % 64;
    preparedArithmeticCache.delete(preparedArithmeticSources[slot]!);
  }
  preparedArithmeticSources[slot] = source;
  preparedArithmeticCache.set(source, { program, units, depth });
}

export const precedence: Record<string, number> = {
  ",": 1, "=": 2, "+=": 2, "-=": 2, "*=": 2, "/=": 2, "%=": 2,
  "<<=": 2, ">>=": 2, "&=": 2, "^=": 2, "|=": 2,
  "?": 3, "||": 4, "&&": 5, "|": 6, "^": 7, "&": 8,
  "==": 9, "!=": 9, "<": 10, "<=": 10, ">": 10, ">=": 10,
  "<<": 11, ">>": 11, "+": 12, "-": 12, "*": 13, "/": 13, "%": 13, "**": 14,
};

const PARSE_SMALL_BIGINTS: readonly bigint[] = Array.from({ length: 1025 }, (_, i) => BigInt(i));

function integer(text: string): bigint {
  const c0 = text.charCodeAt(0);
  if (c0 >= 49 && c0 <= 57 && text.length <= 18) {
    let allDec = true;
    let val = c0 - 48;
    for (let i = 1; i < text.length; i++) {
      const ch = text.charCodeAt(i);
      if (ch < 48 || ch > 57) { allDec = false; break; }
      if (text.length <= 4) val = val * 10 + (ch - 48);
    }
    if (allDec) return text.length <= 4 && val <= 1024 ? PARSE_SMALL_BIGINTS[val]! : BigInt(text);
  }
  if (text === "0" || text === "0x" || text === "0X") return 0n;
  if (/^0[xX][\da-fA-F]+$/u.test(text)) return BigInt.asIntN(64, BigInt(text));
  if (/^0[0-7]+$/u.test(text)) return BigInt.asIntN(64, BigInt(`0o${text.slice(1)}`));
  if (/^0\d+$/u.test(text)) throw new PublicDiagnostic("value too great for base");
  if (/^\d+$/u.test(text)) return BigInt.asIntN(64, BigInt(text));
  const match = /^(\d+)#([\da-zA-Z@_#]*)$/u.exec(text);
  if (!match) throw new PublicDiagnostic("value too great for base");
  if (text.startsWith("0")) {
    throw new PublicDiagnostic(match[1]!.includes("8") || match[1]!.includes("9") ? "value too great for base" : "invalid number");
  }
  const base = Number(match[1]);
  if (base < 2 || base > 64) throw new PublicDiagnostic("invalid arithmetic base");
  if (!match[2]) throw new PublicDiagnostic("invalid integer constant");
  const radix = BigInt(base);
  let value = 0n;
  for (const character of match[2]!) {
    if (character === "#") throw new PublicDiagnostic("invalid number");
    const digit = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ@_".indexOf(base <= 36 ? character.toLowerCase() : character);
    if (digit >= base || digit < 0) throw new PublicDiagnostic("value too great for base");
    value = BigInt.asIntN(64, value * radix + BigInt(digit));
  }
  return value;
}

const sharedTokenValues: string[] = [];
const sharedTokenOffsets: number[] = [];
let sharedTokensBusy = false;

function matchArithOperator(source: string, pos: number): string | undefined {
  const c0 = source.charCodeAt(pos);
  const c1 = source.charCodeAt(pos + 1);
  switch (c0) {
    case 40: return "(";
    case 41: return ")";
    case 126: return "~";
    case 63: return "?";
    case 58: return ":";
    case 44: return ",";
    case 43: return c1 === 43 ? "++" : c1 === 61 ? "+=" : "+";
    case 45: return c1 === 45 ? "--" : c1 === 61 ? "-=" : "-";
    case 42: return c1 === 42 ? "**" : c1 === 61 ? "*=" : "*";
    case 47: return c1 === 61 ? "/=" : "/";
    case 37: return c1 === 61 ? "%=" : "%";
    case 94: return c1 === 61 ? "^=" : "^";
    case 33: return c1 === 61 ? "!=" : "!";
    case 61: return c1 === 61 ? "==" : "=";
    case 38: return c1 === 38 ? "&&" : c1 === 61 ? "&=" : "&";
    case 124: return c1 === 124 ? "||" : c1 === 61 ? "|=" : "|";
    case 60:
      if (c1 === 60) return source.charCodeAt(pos + 2) === 61 ? "<<=" : "<<";
      return c1 === 61 ? "<=" : "<";
    case 62:
      if (c1 === 62) return source.charCodeAt(pos + 2) === 61 ? ">>=" : ">>";
      return c1 === 61 ? ">=" : ">";
    default: return undefined;
  }
}

export function parseArithmetic(source: string, offset = 0, budget = new ParseBudget()): Arithmetic {
  lastParsedSyntaxDepth = 0;
  lastParsedHasSubscript = false;
  lastParsedHasMutation = false;
  lastParsedCompleted = undefined;
  if (source.includes("\\\n")) source = source.replace(/\\\n/gu, "");
  const useShared = !sharedTokensBusy;
  if (useShared) sharedTokensBusy = true;
  const tokenValues = useShared ? sharedTokenValues : [];
  const tokenOffsets = useShared ? sharedTokenOffsets : [];
  let tokenLen = 0;
  try {
  let position = 0;
  let expectsOperand = true;
  while (position < source.length) {
    const ws = source.charCodeAt(position);
    if (ws === 32 || ws === 9 || ws === 10) { position++; continue; }
    if (source[position] === "[") {
      const start = position++;
      let depth = 1;
      let quote = "";
      while (position < source.length && depth) {
        const character = source[position++]!;
        if (character === "\\" && quote !== "'") { position++; continue; }
        if (quote) { if (character === quote) quote = ""; continue; }
        if (character === "'" || character === '"') quote = character;
        else if (character === "[") depth++;
        else if (character === "]") depth--;
        lastParsedSyntaxDepth = Math.max(lastParsedSyntaxDepth, depth);
        if (depth > budget.maxSyntaxDepth) throw new ShellSyntaxError(`Arithmetic nesting exceeds ${budget.maxSyntaxDepth}`, offset + start);
      }
      if (depth) throw new ShellSyntaxError("Unclosed arithmetic subscript", offset + start);
      budget.admit(position - start);
      tokenValues[tokenLen] = source.slice(start, position); tokenOffsets[tokenLen++] = offset + start;
      expectsOperand = false;
      continue;
    }
    let value: string | undefined;
    const c0 = source.charCodeAt(position);
    if (c0 >= 48 && c0 <= 57) {
      let end = position + 1;
      while (end < source.length) {
        const ch = source.charCodeAt(end);
        if ((ch >= 48 && ch <= 57) || (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 35 || ch === 64 || ch === 95) end++;
        else break;
      }
      value = source.slice(position, end);
    } else if ((c0 >= 65 && c0 <= 90) || (c0 >= 97 && c0 <= 122) || c0 === 95) {
      let end = position + 1;
      while (end < source.length) {
        const ch = source.charCodeAt(end);
        if ((ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || (ch >= 48 && ch <= 57) || ch === 95) end++;
        else break;
      }
      value = source.slice(position, end);
    } else {
      value = matchArithOperator(source, position);
      if (expectsOperand && (value === "++" || value === "--")) {
        let next = position + 2;
        while (next < source.length && " \t\n".includes(source[next]!)) next++;
        const code = source.charCodeAt(next);
        // Prefix increment/decrement requires a bare name; otherwise read one sign.
        if (!((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95)) value = value[0]!;
      }
    }
    if (!value) {
      const previous = tokenLen > 0 ? tokenValues[tokenLen - 1] : undefined;
      const quoted = source[position] === "'" || source[position] === "\\";
      const operand = previous === undefined || previous === "(" || previous === ":" || previous === "!" || previous === "~" || precedence[previous] !== undefined;
      throw new ShellSyntaxError(quoted ? operand ? "Quoted arithmetic operand expected" : "Invalid quoted arithmetic operator" : "Unsupported arithmetic token", offset + position);
    }
    budget.admit();
    tokenValues[tokenLen] = value;
    tokenOffsets[tokenLen++] = offset + position;
    position += value.length;
    expectsOperand = value === "(" || value === ":" || value === "!" || value === "~"
      || Object.hasOwn(precedence, value) || (expectsOperand && (value === "++" || value === "--"));
  }
  if (tokenLen === 0) { budget.admit(); return { kind: "literal", value: 0n }; }
  let cursor = 0;
  let depth = 0;
  const invalidWrites: { reason: string; offset: number }[] = [];
  const current = () => cursor < tokenLen ? tokenValues[cursor]! : "";
  const error = (message: string): never => { throw new ShellSyntaxError(message, cursor < tokenLen ? tokenOffsets[cursor]! : offset + source.length); };
  const expression = (minimum = 1): Arithmetic => {
    const firstInvalidWrite = invalidWrites.length;
    if (++depth > budget.maxSyntaxDepth) error(`Arithmetic nesting exceeds ${budget.maxSyntaxDepth}`);
    lastParsedSyntaxDepth = Math.max(lastParsedSyntaxDepth, depth);
    let left: Arithmetic;
    const start = cursor < tokenLen ? tokenOffsets[cursor]! : offset + source.length;
    const token = current();
    cursor++;
    const tc0 = token.charCodeAt(0);
    if (token === "+" || token === "-" || token === "!" || token === "~" || token === "++" || token === "--") {
      budget.admit();
      const operand = expression(15);
      if (token === "++" || token === "--") {
        if (operand.kind !== "name") error("Arithmetic assignment requires a variable");
        lastParsedHasMutation = true;
      }
      left = { kind: "unary", operator: token, operand, postfix: false };
    } else if (token === "(") {
      // Grouping yields a value, not an assignable variable.
      left = expression();
      if (left.kind === "name") {
        budget.admit();
        left = { kind: "unary", operator: "+", operand: left, postfix: false };
      }
      if (current() !== ")") error("Unclosed arithmetic parenthesis");
      cursor++;
    } else if ((tc0 >= 65 && tc0 <= 90) || (tc0 >= 97 && tc0 <= 122) || tc0 === 95) {
      budget.admit();
      left = { kind: "name", name: token };
      if (current().charCodeAt(0) === 91) {
        left.subscript = current().slice(1, -1);
        if (!left.subscript.trim()) error("Invalid arithmetic operand");
        lastParsedHasSubscript = true;
        cursor++;
      }
    }
    else {
      budget.admit();
      try { left = { kind: "literal", value: integer(token) }; }
      catch (failure) {
        if (tc0 >= 48 && tc0 <= 57 && failure instanceof PublicDiagnostic) throw new ArithmeticConstantError(failure.message, start, token);
        throw new ShellSyntaxError("Invalid arithmetic operand", start);
      }
    }
    left!.start = start;
    while (true) {
      const operator = current();
      if (operator === "++" || operator === "--") {
        if (left!.kind !== "name") {
          if (token !== "(") error("Arithmetic assignment requires a variable");
          left = { kind: "invalid-write", operand: left!, reason: "syntax error: operand expected", offset: tokenOffsets[cursor]! + 1, start };
          invalidWrites.push({ reason: left.reason, offset: left.offset });
          cursor++;
          budget.admit();
          continue;
        }
        lastParsedHasMutation = true;
        cursor++;
        budget.admit();
        left = { kind: "unary", operator, operand: left!, postfix: true, start };
        continue;
      }
      const priority = Object.hasOwn(precedence, operator) ? precedence[operator]! : 0;
      if (priority < minimum || priority === 0) break;
      cursor++;
      budget.admit();
      if (operator === "?") {
        const yes = expression();
        if (current() !== ":") error("Expected arithmetic colon");
        cursor++;
        left = { kind: "conditional", condition: left!, yes, no: expression(3), start };
      } else {
        const assignment = priority === 2;
        const operatorOffset = tokenOffsets[cursor - 1]!;
        if (assignment) lastParsedHasMutation = true;
        if (assignment && left!.kind !== "name") {
          invalidWrites.push({ reason: "attempted assignment to non-variable", offset: operatorOffset });
        }
        // Only root comma operands are unconditional; nested ones may be skipped.
        if (operator === "," && depth === 1) lastParsedCompleted = left!;
        const right = expression(priority + (assignment || operator === "**" ? 0 : 1));
        // Keep potentially failing operations deferred, including in skipped branches.
        if (left!.kind === "literal" && right.kind === "literal" && priority >= 6
          && operator !== "/" && operator !== "%" && operator !== "**") {
          left = { kind: "literal", value: BigInt.asIntN(64, binaryArithmeticOp(operator, left!.value, right.value, right.start ?? 0)), start };
          continue;
        }
        left = assignment && left!.kind !== "name"
          ? { kind: "invalid-write", operand: left!, reason: "attempted assignment to non-variable", offset: operatorOffset, start }
          : { kind: "binary", operator, left: left!, right, start };
      }
    }
    // Invalid writes still fail in skipped branches, without evaluating their operands.
    const invalidWrite = invalidWrites[firstInvalidWrite];
    if (invalidWrite) left!.invalidWrite = invalidWrite;
    depth--;
    return left!;
  };
  const tree = expression();
  if (cursor < tokenLen) error("Unexpected arithmetic token");
  return tree;
  } finally {
    if (useShared) {
      // Token slices can retain whole sources after their trees are discarded.
      sharedTokenValues.fill("", 0, tokenLen);
      sharedTokensBusy = false;
    }
  }
}

export function arithmeticEnd(source: string, start: number, allowSubshell = false, maxSyntaxDepth = Infinity): number {
  let depth = 0;
  let quote = "";
  let ansiQuote = false;
  let quotedSubstitutions: number[] | undefined;
  for (let position = start; position < source.length; position++) {
    const character = source[position];
    if (allowSubshell) {
      if (character === "\\" && (quote !== "'" || ansiQuote)) { position++; continue; }
      if (quote === '"' && character === "$" && source[position + 1] === "(") {
        quotedSubstitutions ??= [];
        if (quotedSubstitutions.length >= maxSyntaxDepth) throw new ShellSyntaxError(`Syntax nesting exceeds ${maxSyntaxDepth}`, position);
        quotedSubstitutions.push(depth);
        depth++;
        position++;
        quote = "";
        continue;
      }
      if (quote) {
        if (character === quote) quote = "";
        continue;
      }
      if (character === "'" || character === '"' || character === "`") {
        quote = character;
        ansiQuote = character === "'" && source[position - 1] === "$";
        continue;
      }
    }
    if (character === "(") depth++;
    if (character === ")") {
      if (depth === 0) {
        let nextClose = position + 1;
        while (source.startsWith("\\\n", nextClose)) nextClose += 2;
        if (source[nextClose] === ")") return position;
      }
      if (--depth < 0) {
        if (allowSubshell) return -1;
        break;
      }
      if (quotedSubstitutions !== undefined && quotedSubstitutions.at(-1) === depth) {
        quotedSubstitutions.pop();
        quote = '"';
      }
    }
  }
  throw new ShellSyntaxError("Unterminated arithmetic expression", start);
}

export interface ArithmeticReferences {
  resolve(name: string, subscript?: string): string | Promise<string>;
  read(reference: string): string | undefined | Promise<string | undefined>;
  write(reference: string, value: string): void | Promise<void>;
  readonly isSync?: boolean;
  /** Successful reads stay stable until a write or subscript evaluation. */
  readonly stableReads?: boolean;
}

export function binaryArithmeticOp(operator: string, left: bigint, right: bigint, offset: number): bigint {
  switch (operator) {
    case "+": return left + right;
    case "-": return left - right;
    case "*": return left * right;
    case "/": if (right === 0n) throw new ArithmeticFailure("division by 0", offset); return left / right;
    case "%": if (right === 0n) throw new ArithmeticFailure("division by 0", offset); return left % right;
    case "**": {
      if (right < 0n) throw new ArithmeticFailure("exponent less than 0", offset);
      let result = 1n;
      let base = left;
      let exponent = right;
      while (exponent) {
        if (exponent & 1n) result = BigInt.asIntN(64, result * base);
        exponent >>= 1n;
        base = BigInt.asIntN(64, base * base);
      }
      return result;
    }
    case "<<": return left << (right & 63n);
    case ">>": return left >> (right & 63n);
    case "&": return left & right;
    case "|": return left | right;
    case "^": return left ^ right;
    case "==": return BigInt(left === right);
    case "!=": return BigInt(left !== right);
    case "<": return BigInt(left < right);
    case "<=": return BigInt(left <= right);
    case ">": return BigInt(left > right);
    case ">=": return BigInt(left >= right);
    default: throw new PublicDiagnostic(`Unsupported arithmetic operator ${operator}`);
  }
}

export function formatArithmeticError(program: ArithmeticProgram, error: unknown): never {
  if (error instanceof ArithmeticFailure) throw new ArithmeticDiagnostic(program.source, error.message, error.offset);
  if (error instanceof ArithmeticConstantError) throw new ArithmeticDiagnostic(program.source, error.reason, error.offset, error.offset + error.token.length, error.token);
  if (error instanceof ShellSyntaxError) {
    const offset = error.offset >= program.source.trimEnd().length ? Math.max(0, program.source.trimEnd().length - 1) : error.offset;
    const reason = error.reason === "Quoted arithmetic operand expected" ? "syntax error: operand expected"
      : error.reason === "Invalid quoted arithmetic operator" ? "syntax error: invalid arithmetic operator"
      : error.reason === "Invalid arithmetic operand" ? "arithmetic syntax error: operand expected" : "arithmetic syntax error in expression";
    throw new ArithmeticDiagnostic(program.source, reason, offset);
  }
  throw error;
}

export function evaluateArithmetic(program: ArithmeticProgram, variables: Record<string, string>, budget = new ParseBudget()): bigint {
  const evaluation = arithmeticEvaluation(program, {
    resolve(name, subscript) {
      if (subscript !== undefined) throw new PublicDiagnostic("Array arithmetic requires shell references");
      return name;
    },
    read: name => variables[name],
    write: (name, value) => { variables[name] = value; },
  }, budget);
  let step = evaluation.next();
  while (!step.done) step = evaluation.next(step.value as string | undefined);
  return step.value;
}

export async function evaluateArithmeticReferences(program: ArithmeticProgram, references: ArithmeticReferences, budget = new ParseBudget()): Promise<bigint> {
  const evaluation = arithmeticEvaluation(program, references, budget);
  let step = evaluation.next();
  while (!step.done) {
    try {
      const value = step.value;
      step = evaluation.next((value instanceof Promise ? await value : value) as string | undefined);
    }
    catch (error) { step = evaluation.throw(error); }
  }
  return step.value;
}

function parseVariableArithmetic(source: string, budget: ParseBudget): Arithmetic {
  const cached = variableArithmeticCache.get(source);
  if (cached && cached.depth <= budget.maxSyntaxDepth) {
    budget.admit(cached.units);
    return cached.tree;
  }
  const startUnits = budget.admittedUnits;
  const tree = parseArithmetic(source, 0, budget);
  // Bound both the retained text and tree size; failed parses are never retained.
  if (source.length <= 4096) {
    if (variableArithmeticCache.size >= 64) {
      const oldest = variableArithmeticCache.keys().next().value;
      if (oldest !== undefined) variableArithmeticCache.delete(oldest);
    }
    variableArithmeticCache.set(source, { tree, units: budget.admittedUnits - startUnits, depth: lastParsedSyntaxDepth });
  }
  return tree;
}

export function* arithmeticEvaluation(program: ArithmeticProgram, references: ArithmeticReferences, budget: ParseBudget): Generator<string | undefined | void | Promise<string | undefined | void>, bigint, string | undefined> {
  let resolved: WeakMap<Arithmetic, string> | undefined;
  const visiting = new Set<string>();
  const values = references.stableReads ? new Map<string, { value: bigint; units: number }>() : undefined;
  let revision = 0;
  const binary = binaryArithmeticOp;
  type Frame = { kind: "evaluate"; node: Arithmetic }
    | { kind: "variable"; name: string; program: ArithmeticProgram; resolved: WeakMap<Arithmetic, string> | undefined; revision: number; units: number }
    | { kind: "conditional"; node: Extract<Arithmetic, { kind: "conditional" }> }
    | { kind: "unary"; node: Extract<Arithmetic, { kind: "unary" }> }
    | { kind: "left"; node: Extract<Arithmetic, { kind: "binary" }> }
    | { kind: "right"; node: Extract<Arithmetic, { kind: "binary" }>; left?: bigint }
    | { kind: "invalid-write"; node: { reason: string; offset: number } }
    | { kind: "logical" };
  try {
    if (program.error && !program.completed) throw program.error;
    const pending: Frame[] = [{ kind: "evaluate", node: (program.tree ?? program.completed)! }];
    let value = 0n;
    while (pending.length) {
      const frame = pending.pop()!;
      if (frame.kind === "evaluate") {
        budget.admit(0);
        const node = frame.node;
        if (node.kind === "literal") value = node.value;
        else if (node.kind === "name") {
          // Subscripts can run nested arithmetic or shell code outside this evaluator.
          if (node.subscript !== undefined) {
            values?.clear();
            revision++;
          }
          const reference = (yield references.resolve(node.name, node.subscript))!;
          // Explicit subscripts are evaluated once; bare namerefs resolve again when written.
          if (node.subscript !== undefined) (resolved ??= new WeakMap()).set(node, reference);
          if (visiting.has(reference)) throw new PublicDiagnostic("Arithmetic variable recursion");
          const cached = values?.get(reference);
          if (cached) {
            // Larger costs exceed every finite budget; unlimited callers can still reuse them.
            budget.admit(Math.min(cached.units, Number.MAX_SAFE_INTEGER));
            if (cached.units > Number.MAX_SAFE_INTEGER) budget.admit(1);
            value = cached.value;
            continue;
          }
          const units = budget.admittedUnits;
          const text = yield references.read(reference);
          const fast = fastDecimalLiteral(text, budget);
          if (fast !== undefined) {
            value = fast;
            if (node.subscript === undefined) values?.set(reference, { value, units: budget.admittedUnits - units });
          } else {
            visiting.add(reference);
            pending.push({ kind: "variable", name: reference, program, resolved,
              revision: node.subscript === undefined ? revision : -1, units });
            // Recursive uses of a cached tree must retain their own write targets.
            resolved = undefined;
            program = { source: text ?? "0" };
            pending.push({ kind: "evaluate", node: parseVariableArithmetic(program.source, budget) });
          }
        } else if (node.kind === "invalid-write") {
          pending.push({ kind: "invalid-write", node }, { kind: "evaluate", node: node.operand });
        } else if (node.kind === "conditional") {
          pending.push({ kind: "conditional", node }, { kind: "evaluate", node: node.condition });
        } else if (node.kind === "unary") {
          pending.push({ kind: "unary", node }, { kind: "evaluate", node: node.operand });
        } else if (node.operator === "=") {
          pending.push({ kind: "right", node }, { kind: "evaluate", node: node.right });
        } else {
          pending.push({ kind: "left", node }, { kind: "evaluate", node: node.left });
        }
      } else if (frame.kind === "invalid-write") {
        throw new ArithmeticFailure(frame.node.reason, frame.node.offset);
      } else if (frame.kind === "variable") {
        visiting.delete(frame.name);
        if (frame.revision === revision) values?.set(frame.name, {
          value, units: Math.min(budget.admittedUnits - frame.units, Number.MAX_SAFE_INTEGER + 1),
        });
        program = frame.program;
        resolved = frame.resolved;
      }
      else if (frame.kind === "conditional") {
        const skipped = value ? frame.node.no : frame.node.yes;
        if (skipped.invalidWrite) {
          // Bash validates the yes branch before evaluating the no branch.
          if (!value) throw new ArithmeticFailure(skipped.invalidWrite.reason, skipped.invalidWrite.offset);
          pending.push({ kind: "invalid-write", node: skipped.invalidWrite });
        }
        pending.push({ kind: "evaluate", node: value ? frame.node.yes : frame.node.no });
      } else if (frame.kind === "unary") {
        const { node } = frame;
        const operand = value;
        if (node.operator === "+") value = operand;
        else if (node.operator === "-") value = -operand;
        else if (node.operator === "!") value = BigInt(!operand);
        else if (node.operator === "~") value = ~operand;
        else {
          value = BigInt.asIntN(64, operand + (node.operator === "++" ? 1n : -1n));
          const target = node.operand as Extract<Arithmetic, { kind: "name" }>;
          const reference = resolved?.get(target) ?? (yield references.resolve(target.name, target.subscript))!;
          values?.clear();
          revision++;
          yield references.write(reference, String(value));
          if (node.postfix) value = operand;
        }
        value = BigInt.asIntN(64, value);
      } else if (frame.kind === "left") {
        const { node } = frame;
        if (node.operator === "&&" || node.operator === "||") {
          if (node.operator === "&&" ? value === 0n : value !== 0n) {
            if (node.right.invalidWrite) throw new ArithmeticFailure(node.right.invalidWrite.reason, node.right.invalidWrite.offset);
            value = BigInt(value !== 0n);
          }
          else pending.push({ kind: "logical" }, { kind: "evaluate", node: node.right });
        } else {
          if (node.operator !== ",") pending.push({ kind: "right", node, left: value });
          pending.push({ kind: "evaluate", node: node.right });
        }
      } else if (frame.kind === "right") {
        const { node } = frame;
        if (node.operator !== "=") value = binary(precedence[node.operator] === 2 ? node.operator.slice(0, -1) : node.operator, frame.left!, value, node.right.start ?? 0);
        if (precedence[node.operator] === 2) {
          const target = node.left as Extract<Arithmetic, { kind: "name" }>;
          const reference = resolved?.get(target) ?? (yield references.resolve(target.name, target.subscript))!;
          values?.clear();
          revision++;
          yield references.write(reference, String(BigInt.asIntN(64, value)));
        }
        value = BigInt.asIntN(64, value);
      } else value = BigInt(value !== 0n);
    }
    if (program.error) throw program.error;
    return value;
  } catch (error) {
    formatArithmeticError(program, error);
  }
}
