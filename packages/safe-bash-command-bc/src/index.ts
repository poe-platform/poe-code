import packageMetadata from "../package.json" with { type: "json" };
import { readFuseFileStream } from "safe-bash-contracts/filesystem";
import { yieldTurn } from "safe-bash-contracts/yield";
import { ArithmeticError, mathValue } from "./math.js";
import {
  commandRuntimeIdentity,
  readBytes,
  toByteSource,
  writeBytes,
  type ByteSource,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type VirtualShellPlugin,
} from "safe-bash-contracts";

const encoder = new TextEncoder();
// GNU bc print escapes: a, b, f, n, q, r, t, and backslash.
const printEscapes: Readonly<Record<number, number>> = { 97: 7, 98: 8, 102: 12, 110: 10, 113: 34, 114: 13, 116: 9, 92: 92 };

const pathPosix = {
  resolve(cwd: string, target: string): string {
    const raw = target.startsWith("/") ? target : (cwd.endsWith("/") ? cwd + target : cwd + "/" + target);
    const parts = raw.split("/");
    const stack: string[] = [];
    for (const part of parts) {
      if (!part || part === ".") continue;
      if (part === "..") stack.pop();
      else stack.push(part);
    }
    return "/" + stack.join("/");
  },
};

class UsageError extends Error {
  constructor(message: string) {
    super(message);
  }
}

// Program lines and read() share this cursor, including bytes in the current chunk.
class BcInput {
  private chunk: Uint8Array = new Uint8Array();
  private offset = 0;

  constructor(readonly source: AsyncGenerator<Uint8Array>) {}

  private async available(): Promise<boolean> {
    while (this.offset === this.chunk.length) {
      const next = await this.source.next();
      if (next.done) return false;
      this.chunk = next.value;
      this.offset = 0;
    }
    return true;
  }

  async byte(): Promise<number | undefined> {
    return await this.available() ? this.chunk[this.offset++] : undefined;
  }

  async *lines(): AsyncGenerator<string> {
    const decoder = new TextDecoder();
    let text = "";
    while (await this.available()) {
      const newline = this.chunk.indexOf(10, this.offset);
      const end = newline < 0 ? this.chunk.length : newline + 1;
      text += decoder.decode(this.chunk.subarray(this.offset, end), { stream: true });
      this.offset = end;
      if (newline >= 0) {
        yield text;
        text = "";
      }
    }
    text += decoder.decode();
    if (text) yield text;
  }
}

interface ProgramSource {
  name: string;
  lines: AsyncIterable<string>;
}

// Keep only the current lexical line. File boundaries finish tokens, while
// block comments and the parser's unfinished grammar continue into the next file.
async function* tokenizeSource(sources: AsyncIterable<ProgramSource> | Iterable<ProgramSource>, standard: boolean, tokens: Token[]): AsyncGenerator<void> {
  let comment = false;
  let previous = "";
  let sourceName = "(standard_in)";
  let line = 1;
  for await (const source of sources) {
    sourceName = source.name;
    // A comment's closing delimiter can itself straddle a file boundary.
    let text: string = comment && previous === "*" ? "*" : "";
    let state: "code" | "string" | "comment" | "hash" = comment ? "comment" : "code";
    if (!comment) previous = "";
    line = 1;
    let startLine = 1;
    for await (const part of source.lines) {
      text += part;
      for (let i = 0; i < part.length; i++) {
        const char = part[i]!;
        if (state !== "string" && char === "\\" && (part[i + 1] === "\n" || part[i + 1] === "\r" && part[i + 2] === "\n")) {
          i += part[i + 1] === "\r" ? 2 : 1;
          line++;
          continue;
        }
        if (state === "string") {
          if (char === '"') state = "code";
        } else if (state === "comment") {
          if (previous === "*" && char === "/") { state = "code"; previous = ""; continue; }
        } else if (state === "code") {
          if (char === '"') state = "string";
          else if (char === "#") state = "hash";
          else if (previous === "/" && char === "*") { state = "comment"; previous = ""; continue; }
        }
        previous = char;
        if (char === "\n") {
          line++;
          if (state === "hash") state = "code";
        }
      }
      if (state === "code" && previous === "\n") {
        comment = yield* tokenizeBc(text, standard, tokens, sourceName, startLine, comment);
        // Expose the last tokens without asking for another input line.
        yield;
        text = "";
        startLine = line;
      }
    }
    if (text) {
      comment = yield* tokenizeBc(text, standard, tokens, sourceName, startLine, comment);
      yield;
    }
  }
  if (comment) tokens.push({ sourceName, line, type: "error", value: "unterminated comment" });
}

export interface BcLimits {
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxSteps: number;
  readonly maxScale: number;
  readonly maxExponent: number;
  readonly maxRecursionDepth: number;
  readonly maxObase: number;
}

export interface BcCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<BcLimits>;
  readonly maxInputBytes?: number;
  readonly maxOutputBytes?: number;
  readonly maxSteps?: number;
  readonly maxScale?: number;
  readonly maxExponent?: number;
  readonly maxRecursionDepth?: number;
  readonly maxObase?: number;
}

export type BcCommandOptions = BcCommandsOptions;
export type BcOptions = BcCommandsOptions;

export function settings(options: BcCommandsOptions = {}): BcLimits {
  const limits: BcLimits = {
    maxInputBytes: options.limits?.maxInputBytes ?? options.maxInputBytes ?? Infinity,
    maxOutputBytes: options.limits?.maxOutputBytes ?? options.maxOutputBytes ?? Infinity,
    maxSteps: options.limits?.maxSteps ?? options.maxSteps ?? Infinity,
    maxScale: options.limits?.maxScale ?? options.maxScale ?? Infinity,
    maxExponent: options.limits?.maxExponent ?? options.maxExponent ?? Infinity,
    maxRecursionDepth: options.limits?.maxRecursionDepth ?? options.maxRecursionDepth ?? Infinity,
    maxObase: options.limits?.maxObase ?? options.maxObase ?? Infinity,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) throw new RangeError(`Invalid bc limit: ${name}`);
  }
  return Object.freeze(limits);
}


interface DecimalValue {
  readonly coeff: bigint;
  readonly scale: number;
}

const ZERO: DecimalValue = { coeff: 0n, scale: 0 };
const ONE: DecimalValue = { coeff: 1n, scale: 0 };

function pow10(n: number): bigint {
  if (n <= 0) return 1n;
  return 10n ** BigInt(n);
}

function alignDecimals(a: DecimalValue, b: DecimalValue): { aCoeff: bigint; bCoeff: bigint; scale: number } {
  if (a.scale === b.scale) return { aCoeff: a.coeff, bCoeff: b.coeff, scale: a.scale };
  if (a.scale > b.scale) {
    return { aCoeff: a.coeff, bCoeff: b.coeff * pow10(a.scale - b.scale), scale: a.scale };
  }
  return { aCoeff: a.coeff * pow10(b.scale - a.scale), bCoeff: b.coeff, scale: b.scale };
}

function addDec(a: DecimalValue, b: DecimalValue): DecimalValue {
  const { aCoeff, bCoeff, scale } = alignDecimals(a, b);
  return { coeff: aCoeff + bCoeff, scale };
}

function subDec(a: DecimalValue, b: DecimalValue): DecimalValue {
  const { aCoeff, bCoeff, scale } = alignDecimals(a, b);
  return { coeff: aCoeff - bCoeff, scale };
}

function mulDec(a: DecimalValue, b: DecimalValue, currentScale: number): DecimalValue {
  // GNU bc mul(a, b): result scale is min(a.scale + b.scale, max(scale, a.scale, b.scale))
  const fullScale = a.scale + b.scale;
  const resScale = Math.min(fullScale, Math.max(currentScale, a.scale, b.scale));
  const prod = a.coeff * b.coeff;
  const drop = fullScale - resScale;
  const coeff = drop > 0 ? prod / pow10(drop) : prod;
  return { coeff, scale: resScale };
}

function divDec(a: DecimalValue, b: DecimalValue, currentScale: number): DecimalValue {
  if (b.coeff === 0n) throw new ArithmeticError("Divide by zero");
  const shift = currentScale + b.scale - a.scale;
  const num = shift >= 0 ? a.coeff * pow10(shift) : a.coeff / pow10(-shift);
  return { coeff: num / b.coeff, scale: currentScale };
}

function modDec(a: DecimalValue, b: DecimalValue, currentScale: number): DecimalValue {
  if (b.coeff === 0n) throw new ArithmeticError("Modulo by zero");
  // GNU bc: a % b is a - (a / b) * b at max(scale + b.scale, a.scale)
  const q = divDec(a, b, currentScale);
  const targetScale = Math.max(currentScale + b.scale, a.scale);
  const prod: DecimalValue = { coeff: q.coeff * b.coeff, scale: q.scale + b.scale };
  const { aCoeff, bCoeff, scale } = alignDecimals(a, prod);
  const diff = aCoeff - bCoeff;
  if (scale > targetScale) {
    return { coeff: diff / pow10(scale - targetScale), scale: targetScale };
  }
  if (scale < targetScale) {
    return { coeff: diff * pow10(targetScale - scale), scale: targetScale };
  }
  return { coeff: diff, scale: targetScale };
}

function truncToInt(d: DecimalValue): bigint {
  return d.scale > 0 ? d.coeff / pow10(d.scale) : d.coeff;
}

async function powDec(base: DecimalValue, exp: DecimalValue, currentScale: number, maxExponent: number, tick: () => Promise<void> | undefined): Promise<DecimalValue> {
  let n = truncToInt(exp);
  if (n === 0n) return ONE;
  const neg = n < 0n;
  if (neg) n = -n;
  if (maxExponent !== Infinity && n > BigInt(maxExponent)) throw new Error(`exponent exceeds maximum limit (${maxExponent})`);
  // Keep the coefficient exact; rounding intermediate squares loses carries.
  let coeff = 1n;
  let factor = base.coeff;
  for (let remaining = n; remaining > 0n; remaining >>= 1n) {
    const pending = tick(); if (pending) await pending;
    if (remaining & 1n) coeff *= factor;
    if (remaining > 1n) factor *= factor;
  }
  const fullScale = BigInt(base.scale) * n;
  if (neg) {
    if (coeff === 0n) throw new ArithmeticError("Divide by zero");
    return { coeff: 10n ** (BigInt(currentScale) + fullScale) / coeff, scale: currentScale };
  }
  const scaleLimit = BigInt(Math.max(currentScale, base.scale));
  const resultScale = fullScale < scaleLimit ? fullScale : scaleLimit;
  return { coeff: coeff / (10n ** (fullScale - resultScale)), scale: Number(resultScale) };
}

function cmpDec(a: DecimalValue, b: DecimalValue): number {
  const { aCoeff, bCoeff } = alignDecimals(a, b);
  return aCoeff < bCoeff ? -1 : aCoeff > bCoeff ? 1 : 0;
}

function isNonZero(d: DecimalValue): boolean {
  return d.coeff !== 0n;
}

function sqrtDec(x: DecimalValue, currentScale: number): DecimalValue {
  if (x.coeff < 0n) throw new ArithmeticError("Square root of a negative number");
  if (x.coeff === 0n) return { coeff: 0n, scale: 0 };
  const resScale = Math.max(currentScale, x.scale);
  const shift = 2 * resScale - x.scale;
  const target = shift >= 0 ? x.coeff * pow10(shift) : x.coeff / pow10(-shift);
  if (target === 0n) return { coeff: 0n, scale: resScale };
  let guess = 1n << BigInt(Math.ceil(target.toString(2).length / 2));
  while (true) {
    const next = (guess + target / guess) >> 1n;
    if (next === guess || next === guess + 1n) {
      guess = ( guess + 1n ) * ( guess + 1n ) <= target ? guess + 1n : guess;
      break;
    }
    guess = next;
  }
  return { coeff: guess, scale: resScale };
}

function lengthDec(x: DecimalValue): DecimalValue {
  const absCoeff = x.coeff < 0n ? -x.coeff : x.coeff;
  if (absCoeff === 0n) return { coeff: BigInt(Math.max(1, x.scale)), scale: 0 };
  const digits = absCoeff.toString(10).length;
  return { coeff: BigInt(Math.max(digits, x.scale)), scale: 0 };
}

function parseLiteralInBase(raw: string, ibase: number): DecimalValue {
  const dot = raw.indexOf(".");
  const intPart = (dot >= 0 ? raw.slice(0, dot) : raw).replace(/^0+/, "");
  const fracPart = dot >= 0 ? raw.slice(dot + 1) : "";
  const scale = fracPart.length;
  const baseBig = BigInt(ibase);
  const digitVal = (ch: string): bigint => {
    const code = ch.charCodeAt(0);
    if (code >= 48 && code <= 57) return BigInt(code - 48);
    if (code >= 65 && code <= 90) return BigInt(code - 55);
    return 0n;
  };
  // GNU bc preserves a single integral digit after leading zeros. Base 10
  // includes fractional digits in that decision; other bases convert the
  // integral part separately, even when fractional digits follow.
  if (intPart.length === 1 && scale === 0) return { coeff: digitVal(intPart), scale: 0 };
  let intVal = 0n;
  for (const ch of intPart) {
    const d = digitVal(ch);
    intVal = intVal * baseBig + (d >= baseBig && (ibase === 10 || intPart.length > 1) ? baseBig - 1n : d);
  }
  if (scale === 0) return { coeff: intVal, scale: 0 };
  let fracNum = 0n;
  let fracDen = 1n;
  for (const ch of fracPart) {
    const d = digitVal(ch);
    fracNum = fracNum * baseBig + (d >= baseBig ? baseBig - 1n : d);
    fracDen *= baseBig;
  }
  const scaledFrac = (fracNum * pow10(scale)) / fracDen;
  return { coeff: intVal * pow10(scale) + scaledFrac, scale };
}

// Find the leading radix place without first converting the value to a string.
function leadingPlace(value: bigint, base: bigint): bigint {
  const powers: bigint[] = [];
  for (let power = base; power <= value; power *= power) powers.push(power);
  let place = 1n;
  for (let i = powers.length - 1; i >= 0; i--) {
    const next = place * powers[i]!;
    if (next <= value) place = next;
  }
  return place;
}

function* integerDigits(value: bigint, base: bigint, place = leadingPlace(value, base)): Generator<bigint> {
  for (; place > 0n; place /= base) {
    yield value / place;
    value %= place;
  }
}

function* formatDecimalInBase(val: DecimalValue, obase: bigint): Generator<string> {
  const absCoeff = val.coeff < 0n ? -val.coeff : val.coeff;
  if (absCoeff === 0n) { yield "0"; return; }
  if (val.coeff < 0n) yield "-";
  const scaleFactor = pow10(val.scale);
  const intPart = absCoeff / scaleFactor;
  let rem = absCoeff % scaleFactor;
  const digits = "0123456789ABCDEF";
  const groupPlace = obase > 16n ? leadingPlace(obase - 1n, 10n) : 1n;
  if (intPart > 0n) {
    for (const digit of integerDigits(intPart, obase)) {
      if (obase <= 16n) yield digits[Number(digit)]!;
      else {
        yield " ";
        for (const decimal of integerDigits(digit, 10n, groupPlace)) yield digits[Number(decimal)]!;
      }
    }
  } else if (val.scale === 0) yield "0";
  if (val.scale > 0) {
    yield ".";
    for (let place = 1n; place < scaleFactor; place *= obase) {
      rem *= obase;
      const digit = rem / scaleFactor;
      rem %= scaleFactor;
      if (obase <= 16n) yield digits[Number(digit)]!;
      else {
        if (place > 1n) yield " ";
        for (const decimal of integerDigits(digit, 10n, groupPlace)) yield digits[Number(decimal)]!;
      }
    }
  }
}

interface Token {
  sourceName: string;
  line: number;
  newline?: boolean;
  type: "number" | "string" | "id" | "op" | "punct" | "semi" | "eof" | "comment" | "error";
  raw?: string;
  value?: string;
  name?: string;
}

function* tokenizeBc(source: string, standard: boolean, tokens: Token[], sourceName: string, line: number, comment: boolean): Generator<void, boolean> {
  // A continued line joins tokens and comments, but belongs to a quoted string until print interprets it.
  const continuations: number[] = [];
  let removed = 0;
  const clean = source.includes("\\\n") || source.includes("\\\r\n")
    ? source.replace(/"[^"]*(?:"|$)|\/\*[\s\S]*?(?:\*\/|$)|#(?:\\\r?\n|[^\n])*|\\\r?\n/gu,
        (span, offset: number) => span.startsWith('"') ? span : span.replace(/\\\r?\n/gu, (continuation, innerOffset: number) => {
          continuations.push(offset + innerOffset - removed);
          removed += continuation.length;
          return "";
        }))
    : source;
  let nextBatch = 1024;
  let i = 0;
  let scanned = 0;
  let continued = 0;
  while (i < clean.length) {
    if (tokens.length >= nextBatch) {
      yield;
      nextBatch = tokens.length + 1024;
    }
    for (; scanned < i; scanned++) if (clean[scanned] === "\n") line++;
    while (continued < continuations.length && continuations[continued]! <= i) { line++; continued++; }
    const ch = clean[i]!;
    if (ch === " " || ch === "\t" || ch === "\r") {
      i++;
      continue;
    }
    if (comment || ch === "/" && clean[i + 1] === "*") {
      const end = clean.indexOf("*/", comment ? i : i + 2);
      if (end < 0) return true;
      comment = false;
      i = end + 2;
      continue;
    }
    if (ch === "#") {
      if (standard) tokens.push({ sourceName, line, type: "comment" });
      const end = clean.indexOf("\n", i + 1);
      i = end < 0 ? clean.length : end;
      continue;
    }
    if (ch === "\n" || ch === ";") {
      tokens.push({ sourceName, line: ch === "\n" ? line + 1 : line, newline: ch === "\n", type: "punct", value: ";" });
      i++;
      continue;
    }
    if (ch === '"') {
      const end = clean.indexOf('"', i + 1);
      if (end < 0) {
        tokens.push({ sourceName, line, type: "error", value: 'illegal character: "' });
        i++;
        continue;
      }
      tokens.push({ sourceName, line, type: "string", value: clean.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    if ((ch >= "0" && ch <= "9") || (ch >= "A" && ch <= "Z") || (ch === "." && i + 1 < clean.length && ((clean[i + 1]! >= "0" && clean[i + 1]! <= "9") || (clean[i + 1]! >= "A" && clean[i + 1]! <= "Z")))) {
      let raw = "";
      let seenDot = false;
      while (i < clean.length) {
        const c = clean[i]!;
        if ((c >= "0" && c <= "9") || (c >= "A" && c <= "Z")) {
          raw += c;
          i++;
        } else if (c === "." && !seenDot) {
          seenDot = true;
          raw += c;
          i++;
        } else {
          break;
        }
      }
      if (standard && [...raw].some(digit => digit >= "G" && digit <= "Z")) {
        tokens.push({ sourceName, line, type: "error", value: "Error in numeric constant" });
      } else {
        tokens.push({ sourceName, line, type: "number", raw });
      }
      continue;
    }
    if (ch >= "a" && ch <= "z") {
      let name = "";
      while (i < clean.length && ((clean[i]! >= "a" && clean[i]! <= "z") || (clean[i]! >= "0" && clean[i]! <= "9") || clean[i] === "_")) {
        name += clean[i++]!;
      }
      tokens.push({ sourceName, line, type: "id", name });
      if (name === "quit") break;
      continue;
    }
    const two = clean.slice(i, i + 2);
    if (["++", "--", "+=", "-=", "*=", "/=", "%=", "^=", "==", "!=", "<=", ">=", "&&", "||"].includes(two)) {
      tokens.push({ sourceName, line, type: "op", value: two });
      i += 2;
      continue;
    }
    if ("+-*/%^=<>!".includes(ch)) {
      tokens.push({ sourceName, line, type: "op", value: ch });
      i++;
      continue;
    }
    if ("(){}[],.".includes(ch)) {
      tokens.push({ sourceName, line, type: "punct", value: ch });
      i++;
      continue;
    }
    tokens.push({ sourceName, line, type: "error", value: `illegal character: ${ch}` });
    i++;
  }
  return comment;
}

type Expr = (
  | { kind: "num"; raw: string }
  | { kind: "array"; name: string }
  | { kind: "var"; name: string; index?: Expr }
  | { kind: "unary"; op: string; arg: Expr; prefix: boolean }
  | { kind: "binary"; op: string; left: Expr; right: Expr }
  | { kind: "assign"; op: string; target: { name: string; index?: Expr }; right: Expr }
  | { kind: "call"; name: string; args: Expr[] }
) & { suppressOutput?: boolean };

type StringLiteral = { kind: "str"; value: string };

type Stmt =
  | StringLiteral
  | { kind: "expr"; expr: Expr }
  | { kind: "print"; items: (Expr | StringLiteral)[] }
  | { kind: "block"; stmts: Stmt[] }
  | { kind: "if"; cond: Expr; thenBranch: Stmt; elseBranch?: Stmt }
  | { kind: "while"; cond: Expr; body: Stmt }
  | { kind: "for"; init?: Expr; cond?: Expr; update?: Expr; body: Stmt }
  | { kind: "return"; value?: Expr }
  | { kind: "break" }
  | { kind: "continue" }
  | { kind: "halt" }
  | { kind: "auto"; names: { name: string; array: boolean }[] }
  | { kind: "define"; name: string; void: boolean; params: { name: string; array: boolean; reference: boolean }[]; body: Stmt };

type Diagnostic = { kind: "diagnostic"; sourceName: string; line: number; message: string };

const standardNames = new Set([
  "auto", "break", "define", "for", "ibase", "if", "length", "limits",
  "obase", "quit", "return", "scale", "sqrt", "while", "warranty",
]);
const extensionNames: Readonly<Record<string, string>> = {
  else: "else clause in if statement", halt: "Halt statement", print: "print statement",
  read: "read function", continue: "Continue statement", last: "Last variable", void: "void functions",
};
const reservedNames = new Set([...standardNames, ...Object.keys(extensionNames)]);

class BcParser {
  private pos = 0;
  private errorLine = 1;
  private errorSourceName = "(standard_in)";
  private voidFunction: boolean | undefined;
  private invalid = false;
  private invalidAutoName = false;
  private diagnostics: Diagnostic[] = [];
  private expressionDepth = 0;
  private comparisons = 0;
  private readonly tokens: Token[] = [];
  private readonly source: AsyncGenerator<void>;

  constructor(
    sources: AsyncIterable<ProgramSource> | Iterable<ProgramSource>,
    private readonly standard: boolean,
    private readonly warn: boolean,
    private readonly information: (name: "limits" | "warranty") => Promise<void>,
  ) {
    this.source = tokenizeSource(sources, standard, this.tokens);
  }

  private extension(message: string, line = this.errorLine): void {
    if (!this.standard && !this.warn) return;
    this.invalid ||= this.standard;
    this.diagnostics.push({ kind: "diagnostic", sourceName: this.errorSourceName, line, message: `${this.standard ? "Error:" : "(Warning)"} ${message}` });
  }

  private async at(index: number): Promise<Token | undefined> {
    while (index >= this.tokens.length) {
      const next = await this.source.next();
      if (next.done) break;
    }
    return this.tokens[index];
  }

  private async peek(): Promise<Token | undefined> {
    const token = await this.at(this.pos);
    if (token) { this.errorLine = token.line; this.errorSourceName = token.sourceName; }
    return token;
  }

  private async next(): Promise<Token | undefined> {
    const token = await this.peek();
    this.pos++;
    if (token?.type === "id") {
      const name = token.name!;
      const extension = Object.hasOwn(extensionNames, name) ? extensionNames[name] : undefined;
      if (extension) this.extension(extension, token.line);
      else if (name.length > 1 && !standardNames.has(name)) this.extension(`multiple letter name - ${name}`, token.line);
    } else if (token?.type === "op" && ["&&", "||", "!"].includes(token.value!)) {
      this.extension(`${token.value} operator`, token.line);
    } else if (token?.type === "punct" && token.value === ".") {
      this.extension("Last variable", token.line);
    } else if (token?.type === "comment" && this.standard) {
      this.extension("# comment", token.line);
    } else if (token?.type === "number" && this.warn && /[G-Z]/u.test(token.raw!)) {
      this.extension("Non-standard base in numeric constant", token.line);
    }
    return token;
  }

  private async matchPunct(v: string): Promise<boolean> {
    const t = await this.peek();
    if (t?.type === "punct" && (t.value ?? "") === v) {
      await this.next();
      return true;
    }
    return false;
  }

  private async matchId(name: string): Promise<boolean> {
    const t = await this.peek();
    if (t?.type === "id" && (t.name ?? "") === name) {
      await this.next();
      return true;
    }
    return false;
  }

  async *parseProgram(): AsyncGenerator<Stmt[] | Diagnostic> {
    let pending: Stmt[] = [];
    while (await this.at(this.pos)) {
      while (await this.matchPunct(";")) { /* Consume statement separators. */ }
      if (!(await this.at(this.pos))) break;
      // Recovery can rewind to the start of this statement, never an earlier one.
      if (this.pos >= 1024) {
        this.tokens.splice(0, this.pos);
        this.pos = 0;
      }
      const start = this.pos;
      try {
        pending.push(await this.parseStmt());
        await this.requireSeparator();
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        pending = [];
        const line = this.errorLine;
        const sourceName = this.errorSourceName;
        const failedAt = this.pos;
        this.pos = start;
        let braces = 0;
        let discardNextLine = false;
        const lexicalErrors: Diagnostic[] = [];
        // Skip the failed line and any enclosing block, including a consumed newline.
        while (await this.at(this.pos)) {
          const token = this.tokens[this.pos++]!;
          if (token.type === "error") {
            lexicalErrors.push({ kind: "diagnostic", sourceName: token.sourceName, line: token.line, message: token.value! });
          }
          if (token.type === "punct" && token.value === "{") braces++;
          if (token.type === "punct" && token.value === "}") {
            braces = Math.max(0, braces - 1);
            const previous = this.tokens[this.pos - 2];
            if (braces === 0 && this.invalidAutoName) {
              discardNextLine = previous?.value === ";" && !previous.newline;
            }
          }
          if (this.pos >= failedAt && token.newline && braces === 0) break;
        }
        // After a reserved auto name, GNU bc treats an inline ';}' as another
        // failed statement and discards the next line. A newline before '}'
        // or an omitted semicolon lets execution resume immediately.
        if (discardNextLine) {
          while (await this.at(this.pos)) if (this.tokens[this.pos++]!.newline) break;
        }
        this.invalidAutoName = false;
        yield* this.diagnostics;
        this.diagnostics = [];
        this.invalid = false;
        yield* lexicalErrors;
        if (!lexicalErrors.length) yield { kind: "diagnostic", sourceName, line, message: "syntax error" };
        continue;
      }
      let newline = this.tokens[this.pos - 1]?.newline;
      while (!newline && (await this.matchPunct(";"))) newline ||= this.tokens[this.pos - 1]?.newline;
      yield* this.diagnostics;
      this.diagnostics = [];
      if (newline) {
        if (!this.invalid && pending.length) yield pending;
        pending = [];
        this.invalid = false;
      }
    }
    if (!this.invalid && pending.length) yield pending;
  }

  private async requireSeparator(): Promise<void> {
    const token = await this.peek();
    const previous = this.tokens[this.pos - 1];
    if (!token || token.type === "comment" || token.type === "punct" && (token.value === ";" || token.value === "}") || previous?.type === "punct" && previous.value === ";") return;
    throw new SyntaxError("expected statement separator");
  }

  private async parseStmt(inLoop = false, functionBody = false): Promise<Stmt> {
    if ((await this.peek())?.type === "comment") {
      await this.next();
      return { kind: "block", stmts: [] };
    }
    if (await this.matchId("limits")) {
      await this.information("limits");
      return { kind: "block", stmts: [] };
    }
    if (await this.matchId("warranty")) {
      await this.information("warranty");
      return { kind: "block", stmts: [] };
    }
    if (await this.matchPunct("{")) {
      const stmts: Stmt[] = [];
      while ((await this.peek())?.newline) await this.next();
      if (functionBody && await this.matchId("auto")) {
        const names: { name: string; array: boolean }[] = [];
        while (true) {
          const p = await this.next();
          if (p?.type !== "id") throw new SyntaxError("expected variable name in auto");
          if (reservedNames.has(p.name!)) {
            this.invalidAutoName = true;
            throw new SyntaxError("reserved variable name in auto");
          }
          const array = await this.matchPunct("[");
          if (array && !(await this.matchPunct("]"))) throw new SyntaxError("expected ']' in auto");
          names.push({ name: p.name ?? "", array });
          if (!(await this.matchPunct(","))) break;
        }
        stmts.push({ kind: "auto", names });
        await this.requireSeparator();
      }
      while (true) {
        while (await this.matchPunct(";")) { /* Consume statement separators. */ }
        if (await this.matchPunct("}")) break;
        if (!(await this.at(this.pos))) throw new SyntaxError("expected closing brace");
        stmts.push(await this.parseStmt(inLoop));
        await this.requireSeparator();
      }
      return { kind: "block", stmts };
    }
    if (await this.matchId("define")) {
      const isVoid = await this.matchId("void");
      const nameTok = await this.next();
      if (nameTok?.type !== "id" || reservedNames.has(nameTok.name!)) throw new SyntaxError("expected function name after define");
      if (!(await this.matchPunct("("))) throw new SyntaxError("expected '(' after function name");
      const params: Extract<Stmt, { kind: "define" }>["params"] = [];
      if (!(await this.matchPunct(")"))) {
        while (true) {
          const reference = (await this.peek())?.type === "op" && (await this.peek())?.value === "*";
          if (reference) { await this.next(); this.extension("Call by variable arrays"); }
          const p = await this.next();
          if (p?.type !== "id" || reservedNames.has(p.name!)) throw new SyntaxError("expected parameter name");
          const array = await this.matchPunct("[");
          if (array && !(await this.matchPunct("]"))) throw new SyntaxError("expected ']' in parameter list");
          if (reference && !array) throw new SyntaxError("reference parameter must be an array");
          params.push({ name: p.name ?? "", array, reference });
          if (await this.matchPunct(")")) break;
          if (!(await this.matchPunct(","))) throw new SyntaxError("expected ',' or ')' in parameter list");
        }
      }
      if ((await this.peek())?.newline) this.extension("End of line not allowed");
      while (await this.matchPunct(";")) { /* Consume statement separators. */ }
      if ((await this.peek())?.value === "{" && !(await this.at(this.pos + 1))?.newline) this.extension("End of line required");
      const previousVoid = this.voidFunction;
      this.voidFunction = isVoid;
      try {
        const body = await this.parseStmt(false, true);
        const statements = body.kind === "block" ? body.stmts : [body];
        const autos = statements.flatMap(stmt => stmt.kind === "auto" ? stmt.names : []);
        const scalars = new Set<string>(), arrays = new Set<string>();
        for (const { name, array } of [...params, ...autos]) {
          const names = array ? arrays : scalars;
          if (names.has(name)) throw new SyntaxError("duplicate function binding");
          names.add(name);
        }
        return { kind: "define", name: nameTok.name ?? "", void: isVoid, params, body };
      } finally {
        this.voidFunction = previousVoid;
      }
    }
    if (await this.matchId("auto")) throw new SyntaxError("auto outside initial function declaration");
    if (await this.matchId("if")) {
      if (!(await this.matchPunct("("))) throw new SyntaxError("expected '(' after if");
      const cond = await this.parseExpr(true);
      if (!(await this.matchPunct(")"))) throw new SyntaxError("expected ')' after if condition");
      while (await this.matchPunct(";")) { /* Consume statement separators. */ }
      const thenBranch = await this.parseStmt(inLoop);
      while (!(await this.peek())?.newline && (await this.matchPunct(";"))) { /* Consume statement separators. */ }
      let elseBranch: Stmt | undefined;
      if (await this.matchId("else")) {
        while (await this.matchPunct(";")) { /* Consume statement separators. */ }
        elseBranch = (await this.parseStmt(inLoop));
      }
      return { kind: "if", cond, thenBranch, ...(elseBranch ? { elseBranch } : {}) };
    }
    if (await this.matchId("while")) {
      if (!(await this.matchPunct("("))) throw new SyntaxError("expected '(' after while");
      const cond = await this.parseExpr(true);
      if (!(await this.matchPunct(")"))) throw new SyntaxError("expected ')' after while condition");
      while (await this.matchPunct(";")) { /* Consume statement separators. */ }
      const body = await this.parseStmt(true);
      return { kind: "while", cond, body };
    }
    if (await this.matchId("for")) {
      if (!(await this.matchPunct("("))) throw new SyntaxError("expected '(' after for");
      const init = (await this.peek())?.type === "punct" && (await this.peek())?.value === ";" ? undefined : await this.parseExpr();
      if (!(await this.matchPunct(";"))) throw new SyntaxError("expected ';' in for");
      const cond = (await this.peek())?.type === "punct" && (await this.peek())?.value === ";" ? undefined : await this.parseExpr(true);
      if (!(await this.matchPunct(";"))) throw new SyntaxError("expected ';' in for");
      const update = (await this.peek())?.type === "punct" && (await this.peek())?.value === ")" ? undefined : await this.parseExpr();
      for (const clause of [init, cond, update]) if (!clause) this.extension("Missing expression in for statement");
      if (!(await this.matchPunct(")"))) throw new SyntaxError("expected ')' after for clauses");
      while (await this.matchPunct(";")) { /* Consume statement separators. */ }
      const body = await this.parseStmt(true);
      return {
        kind: "for",
        ...(init ? { init } : {}),
        ...(cond ? { cond } : {}),
        ...(update ? { update } : {}),
        body,
      };
    }
    if (await this.matchId("return")) {
      if (this.voidFunction === undefined) throw new SyntaxError("return outside a function");
      const next = await this.peek();
      if (!next || (next.type === "punct" && ((next.value ?? "") === ";" || (next.value ?? "") === "}"))) {
        return { kind: "return" };
      }
      if (this.voidFunction) throw new SyntaxError("return expression in a void function");
      if (next.type !== "punct" || next.value !== "(") this.extension("return expression requires parenthesis");
      return { kind: "return", value: await this.parseExpr() };
    }
    if (await this.matchId("break")) {
      if (!inLoop) throw new SyntaxError("break outside a loop");
      return { kind: "break" };
    }
    if (await this.matchId("continue")) {
      if (!inLoop) throw new SyntaxError("continue outside a loop");
      return { kind: "continue" };
    }
    if (await this.matchId("quit")) throw new FlowSignal("halt");
    if (await this.matchId("halt")) return { kind: "halt" };
    if (await this.matchId("print")) {
      const items: (Expr | StringLiteral)[] = [];
      do {
        items.push((await this.peek())?.type === "string" ? await this.parseString() : await this.parseExpr());
      } while (await this.matchPunct(","));
      return { kind: "print", items };
    }
    if ((await this.peek())?.type === "string") return await this.parseString();
    return { kind: "expr", expr: await this.parseExpr() };
  }

  private async parseString(): Promise<StringLiteral> {
    const value = (await this.next())!.value ?? "";
    if ((await this.peek())?.type === "op") throw new SyntaxError("string is not a numeric operand");
    return { kind: "str", value };
  }

  private async parseExpr(condition = false): Promise<Expr> {
    const outer = this.expressionDepth++ === 0;
    if (outer) this.comparisons = 0;
    try {
      const expr = await this.parseOr();
      if (outer && this.comparisons > 0 && !condition) this.extension("comparison in expression");
      return expr;
    } finally {
      this.expressionDepth--;
    }
  }

  private async parseAssign(): Promise<Expr> {
    const left = await this.parseAdd();
    const t = await this.peek();
    if (t?.type === "op" && ["=", "+=", "-=", "*=", "/=", "%=", "^="].includes((t.value ?? ""))) {
      if (left.kind !== "var") throw new SyntaxError("invalid assignment target");
      await this.next();
      const right = await this.parseAssign();
      return { kind: "assign", suppressOutput: true, op: (t.value ?? ""), target: { name: ("name" in left ? left.name : ""), ...(left.index ? { index: left.index } : {}) }, right };
    }
    return left;
  }

  private async parseOr(): Promise<Expr> {
    let left = await this.parseAnd();
    while ((await this.peek())?.type === "op" && (await this.peek())?.value === "||") {
      const op = (await this.next())!.value as string;
      const right = await this.parseAnd();
      left = { kind: "binary", op, left, right, suppressOutput: left.suppressOutput === true && right.suppressOutput === true };
    }
    return left;
  }

  private async parseAnd(): Promise<Expr> {
    let left = await this.parseRel();
    while ((await this.peek())?.type === "op" && (await this.peek())?.value === "&&") {
      const op = (await this.next())!.value as string;
      const right = await this.parseRel();
      left = { kind: "binary", op, left, right, suppressOutput: left.suppressOutput === true && right.suppressOutput === true };
    }
    return left;
  }

  private async parseRel(): Promise<Expr> {
    let left = await this.parseAssign();
    while ((await this.peek())?.type === "op" && ["==", "!=", "<=", ">=", "<", ">"].includes((await this.peek())?.value ?? "")) {
      const op = (await this.next())!.value as string;
      this.comparisons++;
      left = { kind: "binary", op, left, right: await this.parseAssign() };
    }
    return left;
  }

  private async parseAdd(): Promise<Expr> {
    let left = await this.parseMul();
    while ((await this.peek())?.type === "op" && ((await this.peek())?.value === "+" || (await this.peek())?.value === "-")) {
      const op = (await this.next())!.value as string;
      left = { kind: "binary", op, left, right: await this.parseMul() };
    }
    return left;
  }

  private async parseMul(): Promise<Expr> {
    let left = await this.parsePow();
    while ((await this.peek())?.type === "op" && ["*", "/", "%"].includes((await this.peek())?.value ?? "")) {
      const op = (await this.next())!.value as string;
      left = { kind: "binary", op, left, right: await this.parsePow() };
    }
    return left;
  }

  private async parsePow(): Promise<Expr> {
    const left = await this.parseUnary();
    if ((await this.peek())?.type === "op" && (await this.peek())?.value === "^") {
      await this.next();
      return { kind: "binary", op: "^", left, right: await this.parsePow() };
    }
    return left;
  }

  private async parseUnary(): Promise<Expr> {
    const t = await this.peek();
    if (t?.type === "op" && ["-", "+", "!", "++", "--"].includes((t.value ?? ""))) {
      await this.next();
      const arg = t.value === "!" ? await this.parseRel() : await this.parseUnary();
      return { kind: "unary", op: (t.value ?? ""), arg, prefix: true, suppressOutput: t.value === "!" && arg.suppressOutput === true };
    }
    return await this.parsePostfix();
  }

  private async parsePostfix(): Promise<Expr> {
    let expr = await this.parsePrimary();
    const t = await this.peek();
    if (t?.type === "op" && ((t.value ?? "") === "++" || (t.value ?? "") === "--")) {
      await this.next();
      expr = { kind: "unary", op: (t.value ?? ""), arg: expr, prefix: false };
    }
    return expr;
  }

  private async parsePrimary(): Promise<Expr> {
    const t = await this.next();
    if (!t) throw new SyntaxError("unexpected end of expression");
    if (t.type === "number") return { kind: "num", raw: (t.raw ?? "") };
    if (t.type === "punct" && (t.value ?? "") === ".") return { kind: "var", name: "last" };
    if (t.type === "punct" && (t.value ?? "") === "(") {
      const expr = await this.parseExpr();
      if (!(await this.matchPunct(")"))) throw new SyntaxError("expected ')'");
      return { ...expr, suppressOutput: false };
    }
    if (t.type === "id") {
      if (await this.matchPunct("(")) {
        const args: Expr[] = [];
        if (!(await this.matchPunct(")"))) {
          while (true) {
            args.push(await this.parseExpr());
            if (await this.matchPunct(")")) break;
            if (!(await this.matchPunct(","))) throw new SyntaxError("expected ',' or ')' in function call");
          }
        }
        if (["sqrt", "length", "scale", "abs"].includes(t.name ?? "") && args.length !== 1 || t.name === "read" && args.length !== 0) {
          throw new SyntaxError("invalid builtin argument count");
        }
        return { kind: "call", name: (t.name ?? ""), args };
      }
      if (await this.matchPunct("[")) {
        if (await this.matchPunct("]")) return { kind: "array", name: t.name ?? "" };
        const index = await this.parseExpr();
        if (!(await this.matchPunct("]"))) throw new SyntaxError("expected ']'");
        return { kind: "var", name: (t.name ?? ""), index };
      }
      return { kind: "var", name: (t.name ?? "") };
    }
    throw new SyntaxError(`unexpected token '${"value" in t ? (t.value ?? "") : "raw" in t ? (t.raw ?? "") : (t.name ?? "")}'`);
  }
}

class FlowSignal {
  constructor(readonly kind: "break" | "continue" | "return" | "halt", readonly value?: DecimalValue) {}
}

export function createBcCommand(options: BcCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  const maxSteps = limits.maxSteps;
  const maxScale = limits.maxScale;
  const maxInputBytes = limits.maxInputBytes;

  return {
    name: "bc",
    description: "Arbitrary-precision calculator language",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      let inputBytes = 0;
      const admit = (bytes: number): void => {
        context.signal.throwIfAborted();
        context.inputBudget?.check(inputBytes += bytes);
      };
      context.signal.throwIfAborted();
      try {
    let outBuffer = new Uint8Array();
    let outputBytes = 0;
    let bufferedBytes = 0;
    const configuredWidth = Number(context.env.BC_LINE_LENGTH ?? 70);
    const lineLength = Number.isSafeInteger(configuredWidth) && (configuredWidth === 0 || configuredWidth > 2) ? configuredWidth : 70;
    let outputColumn = 0;

    const checkOutput = (length: number): void => {
      if (outputBytes + length > limits.maxOutputBytes) {
        throw new Error(`output exceeds maximum size (${limits.maxOutputBytes} bytes)`);
      }
    };
    const appendOutput = (text: string | Uint8Array): void => {
      if (typeof text === "string") {
        let length = 0;
        for (const char of text) {
          const point = char.codePointAt(0)!;
          length += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
          checkOutput(length);
        }
      } else checkOutput(text.length);
      const bytes = typeof text === "string" ? encoder.encode(text) : text;
      const end = bufferedBytes + bytes.length;
      if (end > outBuffer.length) {
        const grown = new Uint8Array(Math.min(limits.maxOutputBytes, Math.max(64, end, 2 * outBuffer.length)));
        grown.set(outBuffer);
        outBuffer = grown;
      }
      outBuffer.set(bytes, bufferedBytes);
      bufferedBytes = end;
      outputBytes += bytes.length;
      const newline = bytes.lastIndexOf(10);
      outputColumn = newline < 0 ? outputColumn + bytes.length : bytes.length - newline - 1;
    };

    const appendString = (text: string | Uint8Array): void => {
      if (lineLength === 0) { appendOutput(text); return; }
      let column = outputColumn;
      let length = 0;
      let offset = 0;
      const continuations: number[] = [];
      for (const char of text) {
        const newline = char === "\n" || char === 10;
        const point = typeof char === "string" ? char.codePointAt(0)! : char;
        const bytes = typeof char === "number" || point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
        for (let i = 0; i < bytes; i++) {
          if (!newline && column >= lineLength - 2) {
            length += 2;
            continuations.push(offset);
            column = 0;
          }
          checkOutput(++length);
          column = newline ? 0 : column + 1;
          offset++;
        }
      }
      // Admit the entire string, including continuations, before emitting any of it.
      const bytes = typeof text === "string" ? encoder.encode(text) : text;
      let start = 0;
      for (const end of continuations) {
        appendOutput(bytes.subarray(start, end));
        appendOutput("\\\n");
        start = end;
      }
      appendOutput(bytes.subarray(start));
    };

    const flushOutput = async (): Promise<void> => {
      context.signal.throwIfAborted();
      if (!bufferedBytes) return;
      const bytes = outBuffer.subarray(0, bufferedBytes);
      bufferedBytes = 0;
      outBuffer = new Uint8Array();
      await writeBytes(context.stdout, bytes, context.signal);
      context.signal.throwIfAborted();
    };

    const version = `bc (Safe Bash) ${packageMetadata.version}\nCopyright (c) 2026 Poe Platform\n`;
    const warranty = `${version}\nMIT License.\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.\n`;
    const help = `Usage: bc [options] [file ...]
  -h, --help          Print usage and exit
  -v, --version       Print version and exit
  -l, --mathlib       Enable the math library (scale 20)
  -s, --standard      Reject extensions to POSIX bc
  -w, --warn          Warn about extensions to POSIX bc
  -q, --quiet         Suppress the welcome banner
  -i, --interactive   Accept interactive mode
  -e, --expression    Evaluate an expression
`;
    let mathlib = false;
    let standard = context.env.POSIXLY_CORRECT !== undefined;
    let warn = false;
    let information: "help" | "version" | undefined;
    const files: string[] = [];
    const expressions: string[] = [];
    const longOptions = ["--help", "--version", "--standard", "--warn", "--mathlib", "--expression", "--quiet", "--interactive"];
    // GNU bc splits BC_ENV_ARGS on spaces, without shell expansion or quoting.
    for (const args of [(context.env.BC_ENV_ARGS ?? "").split(" ").filter(Boolean), context.args]) {
      let ended = false;
      for (let idx = 0; idx < args.length; idx++) {
        let arg = args[idx]!;
        if (ended) {
          files.push(arg);
          continue;
        }
        if (arg === "--") {
          ended = true;
          continue;
        }
        if (arg.startsWith("--")) {
          const equals = arg.indexOf("=");
          const name = equals < 0 ? arg : arg.slice(0, equals);
          const matches = longOptions.filter(option => option.startsWith(name));
          if (matches.length === 1) arg = matches[0]! + (equals < 0 ? "" : arg.slice(equals));
        }
        if (arg === "--help" || arg === "--version") {
          information = arg === "--help" ? "help" : "version";
          break;
        }
        if (arg === "--standard") { standard = true; continue; }
        if (arg === "--warn") { warn = true; continue; }
        if (arg === "--mathlib") {
          mathlib = true;
          continue;
        }
        if (arg === "--expression") {
          expressions.push(args[++idx] ?? "");
          continue;
        }
        if (arg.startsWith("--expression=")) {
          expressions.push(arg.slice("--expression=".length));
          continue;
        }
        if (arg === "--quiet" || arg === "--interactive") {
          continue;
        }
        if (arg.startsWith("-") && arg.length > 1) {
          for (let i = 1; i < arg.length; i++) {
            const f = arg[i]!;
            if (f === "h" || f === "v") { information = f === "h" ? "help" : "version"; break; }
            if (f === "s") standard = true;
            else if (f === "w") warn = true;
            else if (f === "l") mathlib = true;
            else if (f === "e") {
              const rest = i < arg.length - 1 ? arg.slice(i + 1) : (args[++idx] ?? "");
              expressions.push(rest);
              break;
            } else if (f === "q" || f === "i") continue;
            else throw new UsageError(`invalid option -- '${f}'`);
          }
          if (information) break;
          continue;
        }
        files.push(arg);
        if (context.env.POSIXLY_CORRECT !== undefined) ended = true;
      }
      if (information) break;
    }
    if (information) {
      appendOutput(information === "help" ? help : version);
      context.signal.throwIfAborted();
      await flushOutput();
      context.signal.throwIfAborted();
      return { exitCode: 0 };
    }

    let scale = mathlib ? 20 : 0;
    if (scale > maxScale) throw new Error(`scale (${scale}) out of bounds [0, ${maxScale}]`);

    let programBytes = expressions.reduce((total, expression) => total + encoder.encode(expression).byteLength, 0);
    if (programBytes > maxInputBytes) throw new Error(`bc program exceeds maximum input size (${maxInputBytes} bytes)`);
    const inputChunks = async function* (source: ByteSource): AsyncGenerator<Uint8Array> {
      for await (const chunk of readBytes(source, context.signal)) {
        admit(chunk.byteLength);
        programBytes += chunk.byteLength;
        if (programBytes > maxInputBytes) throw new Error(`input exceeds maximum size (${maxInputBytes} bytes)`);
        yield chunk;
      }
    };
    const stdin = new BcInput(inputChunks(context.stdin));
    const readInputByte = async (): Promise<number | undefined> => {
      const pending = tick();
      if (pending) await pending;
      return stdin.byte();
    };

    let ibase = 10;
    let obase = 10n;
    let last: DecimalValue = ZERO;
    const globals = new Map<string, DecimalValue>();
    const arrays = new Map<string, Map<string, DecimalValue>>();
    const funcs = new Map<string, Extract<Stmt, { kind: "define" }>>();
    const callStack: { name: string; ibase: number; scalars: Map<string, DecimalValue>; arrays: Map<string, Map<string, DecimalValue>> }[] = [];
    let steps = 0;
    const appendNumber = (value: DecimalValue): void => {
      let text = "";
      for (const digit of formatDecimalInBase(value, obase)) {
        // Keep each existing output segment atomic, including its continuation.
        if (lineLength !== 0 && outputColumn + text.length >= lineLength - 2) {
          checkOutput(text.length + 2);
          appendOutput(text + "\\\n");
          text = "";
        }
        checkOutput(text.length + digit.length);
        text += digit;
      }
      appendOutput(text);
    };

    const tick = (): Promise<void> | undefined => {
      context.signal.throwIfAborted();
      if (++steps > maxSteps) throw new Error(`bc execution exceeded maximum step limit (${maxSteps})`);
      if ((steps & 4095) === 0) {
        return yieldTurn(context.signal);
      }
      return undefined;
    };

    const getArray = (name: string): Map<string, DecimalValue> => {
      for (let i = callStack.length - 1; i >= 0; i--) {
        const local = callStack[i]!.arrays.get(name);
        if (local) return local;
      }
      let array = arrays.get(name);
      if (!array) {
        array = new Map();
        arrays.set(name, array);
      }
      return array;
    };

    const arrayKey = (name: string, index: DecimalValue): string => {
      const integer = truncToInt(index);
      if (index.coeff < 0n || integer === 0n && index.coeff !== 0n) {
        throw new ArithmeticError(`Array ${name} subscript out of bounds.`);
      }
      return integer.toString(10);
    };

    const getVar = (name: string, index?: DecimalValue): DecimalValue => {
      if (index !== undefined) {
        const key = arrayKey(name, index);
        return getArray(name).get(key) ?? ZERO;
      }
      if (name === "scale") return { coeff: BigInt(scale), scale: 0 };
      if (name === "ibase") return { coeff: BigInt(ibase), scale: 0 };
      if (name === "obase") return { coeff: obase, scale: 0 };
      if (name === "last") return last;
      for (let i = callStack.length - 1; i >= 0; i--) {
        const frame = callStack[i]!.scalars;
        if (frame.has(name)) return frame.get(name)!;
      }
      return globals.get(name) ?? ZERO;
    };

    const setVar = async (name: string, index: DecimalValue | undefined, val: DecimalValue, op = "="): Promise<DecimalValue> => {
      if (index !== undefined) {
        const key = arrayKey(name, index);
        getArray(name).set(key, val);
        return val;
      }
      if (name === "scale" || name === "ibase" || name === "obase") {
        let integer = truncToInt(val);
        let warning: string | undefined;
        const minimum = name === "scale" ? 0n : 2n;
        if (val.coeff < 0n || integer < minimum) {
          warning = op === "--"
            ? name === "scale" ? "scale can not be negative in -- " : `${name} too small in --`
            : val.coeff < 0n ? `negative ${name}, set to ${minimum}` : `${name} too small, set to ${minimum}`;
          integer = minimum;
        }
        if (name === "ibase") {
          const maximum = standard ? 16n : 36n;
          if (integer > maximum) {
            warning = op === "++" ? "ibase too big in ++" : `ibase too large, set to ${maximum}`;
            integer = maximum;
          }
          ibase = Number(integer);
        } else if (name === "scale") {
          if (maxScale !== Infinity && integer > BigInt(maxScale)) throw new Error(`scale (${integer}) out of bounds [0, ${maxScale}]`);
          scale = Number(integer);
        } else {
          if (limits.maxObase !== Infinity && integer > BigInt(limits.maxObase)) {
            throw new Error(`obase (${integer}) out of bounds [2, ${limits.maxObase}]`);
          }
          obase = integer;
        }
        if (warning) {
          context.signal.throwIfAborted();
          await writeBytes(context.stderr, encoder.encode(`bc: Runtime warning (func=${callStack.at(-1)?.name ?? "(main)"}): ${warning}\n`), context.signal);
          context.signal.throwIfAborted();
        }
        return val;
      }
      if (name === "last") {
        last = val;
        return val;
      }
      for (let i = callStack.length - 1; i >= 0; i--) {
        const frame = callStack[i]!.scalars;
        if (frame.has(name)) {
          frame.set(name, val);
          return val;
        }
      }
      globals.set(name, val);
      return val;
    };

    function evalExpr(expr: Expr): Promise<DecimalValue>;
    function evalExpr(expr: Expr, statement: true): Promise<DecimalValue | undefined>;
    async function evalExpr(expr: Expr, statement = false): Promise<DecimalValue | undefined> {
      { const p = tick(); if (p) await p; }
      switch (expr.kind) {
        case "num":
          return parseLiteralInBase(expr.raw, callStack.at(-1)?.ibase ?? ibase);
        case "array":
          throw new Error("array argument requires an array parameter");
        case "var":
          return getVar(expr.name, expr.index ? await evalExpr(expr.index) : undefined);
        case "assign": {
          const index = expr.target.index ? await evalExpr(expr.target.index) : undefined;
          if (expr.op === "=") return setVar(expr.target.name, index, await evalExpr(expr.right));
          const cur = getVar(expr.target.name, index);
          const r = await evalExpr(expr.right);
          let next: DecimalValue;
          if (expr.op === "+=") next = addDec(cur, r);
          else if (expr.op === "-=") next = subDec(cur, r);
          else if (expr.op === "*=") next = mulDec(cur, r, scale);
          else if (expr.op === "/=") next = divDec(cur, r, scale);
          else if (expr.op === "%=") next = modDec(cur, r, scale);
          else next = await powDec(cur, r, scale, limits.maxExponent, tick);
          return setVar(expr.target.name, index, next);
        }
        case "unary": {
          if (expr.op === "++" || expr.op === "--") {
            if (expr.arg.kind !== "var") throw new Error("invalid increment/decrement target");
            const index = expr.arg.index ? await evalExpr(expr.arg.index) : undefined;
            const cur = getVar(expr.arg.name, index);
            const next = expr.op === "++" ? addDec(cur, ONE) : subDec(cur, ONE);
            await setVar(expr.arg.name, index, next, expr.op);
            return expr.prefix ? getVar(expr.arg.name, index) : cur;
          }
          const v = await evalExpr(expr.arg);
          if (expr.op === "-") return { coeff: -v.coeff, scale: v.scale };
          if (expr.op === "+") return v;
          if (expr.op === "!") return isNonZero(v) ? ZERO : ONE;
          return v;
        }
        case "binary": {
          if (expr.op === "&&") {
            const l = await evalExpr(expr.left);
            if (!isNonZero(l)) return ZERO;
            const r = await evalExpr(expr.right);
            return isNonZero(r) ? ONE : ZERO;
          }
          if (expr.op === "||") {
            const l = await evalExpr(expr.left);
            if (isNonZero(l)) return ONE;
            const r = await evalExpr(expr.right);
            return isNonZero(r) ? ONE : ZERO;
          }
          const l = await evalExpr(expr.left);
          const r = await evalExpr(expr.right);
          switch (expr.op) {
            case "+": return addDec(l, r);
            case "-": return subDec(l, r);
            case "*": return mulDec(l, r, scale);
            case "/": return divDec(l, r, scale);
            case "%": return modDec(l, r, scale);
            case "^": return await powDec(l, r, scale, limits.maxExponent, tick);
            case "==": return cmpDec(l, r) === 0 ? ONE : ZERO;
            case "!=": return cmpDec(l, r) !== 0 ? ONE : ZERO;
            case "<": return cmpDec(l, r) < 0 ? ONE : ZERO;
            case "<=": return cmpDec(l, r) <= 0 ? ONE : ZERO;
            case ">": return cmpDec(l, r) > 0 ? ONE : ZERO;
            case ">=": return cmpDec(l, r) >= 0 ? ONE : ZERO;
          }
          return ZERO;
        }
        case "call": {
          if (expr.name === "read") {
            await flushOutput();
            if (expr.args.length !== 0) throw new ArithmeticError("read() takes no arguments");
            let byte = await readInputByte();
            while (byte !== undefined && (byte === 32 || byte >= 9 && byte <= 13)) byte = await readInputByte();
            if (byte === undefined) throw new ArithmeticError("read() reached end of input");
            const negative = byte === 45;
            if (byte === 43 || byte === 45) byte = await readInputByte();
            let raw = "";
            let dot = false;
            while (byte !== undefined) {
              if (byte === 92) {
                byte = await readInputByte();
                if (byte === 10) { byte = await readInputByte(); continue; }
                break;
              }
              if (byte === 46 && !dot) dot = true;
              else if (!(byte >= 48 && byte <= 57 || byte >= 65 && byte <= 90)) break;
              raw += String.fromCharCode(byte);
              byte = await readInputByte();
            }
            if (raw.length === 0 || raw === ".") throw new ArithmeticError("read() expected a number");
            const value = parseLiteralInBase(raw, ibase);
            return negative ? { coeff: -value.coeff, scale: value.scale } : value;
          }
          const args: (DecimalValue | Map<string, DecimalValue>)[] = [];
          for (const a of expr.args) {
            args.push(a.kind === "array" ? getArray(a.name) : await evalExpr(a));
          }
          if (args.every((arg): arg is DecimalValue => !(arg instanceof Map))) {
            const arg0 = args[0] ?? ZERO;
            if (expr.name === "sqrt") return sqrtDec(arg0, scale);
            if (expr.name === "scale") return { coeff: BigInt(arg0.scale), scale: 0 };
            if (expr.name === "length") return lengthDec(arg0);
            if (expr.name === "abs") return { coeff: arg0.coeff < 0n ? -arg0.coeff : arg0.coeff, scale: arg0.scale };
            if (mathlib && !funcs.has(expr.name)) {
              const result = await mathValue(expr.name, args, scale, tick);
              if (result) return result;
            }
          }
          const fn = funcs.get(expr.name);
          if (!fn) throw new ArithmeticError(`Function ${expr.name} not defined.`);
          if (fn.void && !statement) throw new ArithmeticError("void function used where a value is required");
          if (callStack.length >= limits.maxRecursionDepth) throw new Error(`bc function recursion depth exceeded (${limits.maxRecursionDepth})`);
          const frame = { name: expr.name, ibase, scalars: new Map<string, DecimalValue>(), arrays: new Map<string, Map<string, DecimalValue>>() };
          if (args.length !== fn.params.length) throw new ArithmeticError(`Function ${expr.name} argument count mismatch.`);
          for (let i = 0; i < fn.params.length; i++) {
            const param = fn.params[i]!;
            const arg = args[i]!;
            if (param.array !== (arg instanceof Map)) throw new ArithmeticError(`Function ${expr.name} argument type mismatch.`);
            if (arg instanceof Map && param.reference) {
              frame.arrays.set(param.name, arg);
            } else if (arg instanceof Map) {
              const copy = new Map<string, DecimalValue>();
              for (const [key, value] of arg) {
                const pending = tick();
                if (pending) await pending;
                copy.set(key, value);
              }
              frame.arrays.set(param.name, copy);
            } else {
              frame.scalars.set(param.name, arg);
            }
          }
          callStack.push(frame);
          try {
            await execStmt(fn.body);
            return fn.void ? undefined : ZERO;
          } catch (sig) {
            if (sig instanceof ArithmeticError) sig.functionName ??= expr.name;
            if (sig instanceof FlowSignal && sig.kind === "return") {
              return fn.void ? undefined : sig.value ?? ZERO;
            }
            throw sig;
          } finally {
            callStack.pop();
          }
        }
      }
    }

    const execStmt = async (stmt: Stmt): Promise<void> => {
      { const p = tick(); if (p) await p; }
      switch (stmt.kind) {
        case "define":
          funcs.set(stmt.name, stmt);
          return;
        case "auto": {
          const frame = callStack.at(-1);
          if (frame) {
            for (const { name, array } of stmt.names) {
              if (array) {
                if (!frame.arrays.has(name)) frame.arrays.set(name, new Map());
              } else if (!frame.scalars.has(name)) frame.scalars.set(name, ZERO);
            }
          }
          return;
        }
        case "block":
          for (const s of stmt.stmts) await execStmt(s);
          return;
        case "if":
          if (isNonZero(await evalExpr(stmt.cond))) {
            await execStmt(stmt.thenBranch);
          } else if (stmt.elseBranch) {
            await execStmt(stmt.elseBranch);
          }
          return;
        case "while":
          while (isNonZero(await evalExpr(stmt.cond))) {
            try {
              await execStmt(stmt.body);
            } catch (sig) {
              if (sig instanceof FlowSignal) {
                if (sig.kind === "break") break;
                if (sig.kind === "continue") continue;
              }
              throw sig;
            }
          }
          return;
        case "for":
          if (stmt.init) await evalExpr(stmt.init);
          while (!stmt.cond || isNonZero(await evalExpr(stmt.cond))) {
            try {
              await execStmt(stmt.body);
            } catch (sig) {
              if (sig instanceof FlowSignal) {
                if (sig.kind === "break") break;
                if (sig.kind === "continue") {
                  if (stmt.update) await evalExpr(stmt.update);
                  continue;
                }
              }
              throw sig;
            }
            if (stmt.update) await evalExpr(stmt.update);
          }
          return;
        case "print":
          for (const item of stmt.items) {
            if (item.kind === "str") {
              if (!item.value.includes("\\")) { appendString(item.value); continue; }
              const bytes = encoder.encode(item.value);
              let end = 0;
              for (let i = 0; i < bytes.length; i++) {
                if (bytes[i] !== 92) { bytes[end++] = bytes[i]!; continue; }
                const escaped = printEscapes[bytes[++i]!];
                if (escaped !== undefined) bytes[end++] = escaped;
              }
              appendString(bytes.subarray(0, end));
            } else {
              const v = await evalExpr(item);
              last = v;
              appendNumber(v);
            }
          }
          await flushOutput();
          return;
        case "return":
          throw new FlowSignal("return", stmt.value ? await evalExpr(stmt.value) : ZERO);
        case "break":
          throw new FlowSignal("break");
        case "continue":
          throw new FlowSignal("continue");
        case "halt":
          throw new FlowSignal("halt");
        case "str":
          appendString(stmt.value);
          await flushOutput();
          return;
        case "expr": {
          const val = await evalExpr(stmt.expr, true);
          if (val === undefined) return;
          if (!stmt.expr.suppressOutput) {
            last = val;
            appendNumber(val);
            appendOutput("\n");
            await flushOutput();
          }
          return;
        }
      }
    };

    const executeProgram = async (program: AsyncIterable<ProgramSource> | Iterable<ProgramSource>): Promise<void> => {
      for await (const s of new BcParser(program, standard, warn, async name => {
        appendOutput(name === "warranty" ? warranty :
          `BC_BASE_MAX     = ${limits.maxObase}\nBC_DIM_MAX      = Infinity\nBC_SCALE_MAX    = ${maxScale}\nBC_STRING_MAX   = ${maxInputBytes}\nMAX Exponent    = ${limits.maxExponent}\nNumber of vars  = Infinity\n`);
        await flushOutput();
      }).parseProgram()) {
        if (!Array.isArray(s)) {
          await flushOutput();
          context.signal.throwIfAborted();
          await writeBytes(context.stderr, encoder.encode(`${s.sourceName} ${s.line}: ${s.message}\n`), context.signal);
          context.signal.throwIfAborted();
          continue;
        }
        try {
          for (const stmt of s) await execStmt(stmt);
        } catch (error) {
          if (!(error instanceof ArithmeticError)) throw error;
          await flushOutput();
          context.signal.throwIfAborted();
          await writeBytes(context.stderr, encoder.encode(`bc: Runtime error (func=${error.functionName ?? "(main)"}): ${error.message}\n`), context.signal);
          context.signal.throwIfAborted();
        }
      }
    };

    const programSources = async function* (): AsyncGenerator<ProgramSource> {
      for (const file of files) {
        const source = file === "-" ? stdin : new BcInput(inputChunks(readFuseFileStream(context.fs, pathPosix.resolve(context.cwd, file), { signal: context.signal })));
        try {
          yield { name: file === "-" ? "(standard_in)" : file, lines: source.lines() };
        } finally {
          if (source !== stdin) await source.source.return(undefined);
        }
      }
      if (!files.includes("-") && (files.length > 0 || expressions.length === 0)) {
        yield { name: "(standard_in)", lines: stdin.lines() };
      }
    };
    const programs = programSources();
    let executionFailure: { error: unknown } | undefined;
    try {
      for (const expression of expressions) {
        await executeProgram([{ name: "(standard_in)", lines: new BcInput(readBytes(toByteSource(expression), context.signal)).lines() }]);
      }
      await executeProgram(programs);
    } catch (sig) {
      if (!(sig instanceof FlowSignal && sig.kind === "halt")) {
        if (sig instanceof Error && (sig.name === "AbortError" || sig.name === "BudgetExceededError")) throw sig;
        executionFailure = { error: sig };
      }
    } finally {
      await programs.return(undefined);
      await stdin.source.return(undefined);
    }

    context.signal.throwIfAborted();
    if (outputBytes) {
      await flushOutput();
      context.signal.throwIfAborted();
    }
    if (executionFailure) throw executionFailure.error;
    return { exitCode: 0 };
      } catch (err) {
        context.signal.throwIfAborted();
        if (err instanceof Error && (err.name === "AbortError" || err.name === "BudgetExceededError")) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        const code = err instanceof UsageError ? 2 : 1;
        await writeBytes(context.stderr, encoder.encode(`bc: ${msg}\n`), context.signal);
        context.signal.throwIfAborted();
        return { exitCode: code };
      }
    },
  };
}

export function createBcCommands(options: BcCommandsOptions = {}): readonly CommandDefinition[] {
  return [createBcCommand(options)];
}

export function bcCommands(options: BcCommandOptions = {}): VirtualShellPlugin {
  const command = createBcCommand(options);
  return {
    name: "bc-commands",
    setup(host) {
      if (!options.replace && host.commands.has(command.name)) {
        throw new Error(`Command already registered: ${command.name}`);
      }
      host.commands.register(command, { replace: options.replace ?? false });
    },
  };
}
