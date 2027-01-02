import { isShellIdentifier, variableTarget } from "./variable-target.js";
import { latin1Bytes } from "../byte-encoding.js";
import { ShellSyntaxError } from "./types.js";
import type { ShellParseOptions } from "./types.js";
import { ParseBudget } from "./parse-budget.js";
import { SourceLineIndex } from "./source-line-index.js";
import { sliceScalarString } from "./string-operations.js";
import { arithmeticEnd, prepareArithmetic } from "./arithmetic.js";
import type { ArithmeticProgram } from "./arithmetic.js";
import { arraySelector, compoundEntry, compoundHead, elementAssignment, getArrayAssignment, getArraySelector, isQuoteMarker, prefixNameQuoteGroups, scalarAssignmentName, setArrayAssignment, setArraySelector, setQuoteMarker, stringIndex } from "./arrays/syntax.js";
import type { ArrayEntry, ArraySelector } from "./arrays/syntax.js";
import { conditionalBinary, conditionalUnary } from "./conditional.js";
import type { ConditionalExpression } from "./conditional.js";
import { concatShellValues, shellValueBytes, shellValueFromBytes, shellValueText } from "../contracts/value.js";
import type { ByteShellValue, ShellValue } from "../contracts/value.js";

export interface ShellSyntaxDeclarations {
  readonly arrayKeys?: true;
  readonly indexedElementOperators?: true;
  readonly indexedDeclarations?: readonly "readonly"[];
  readonly listTerminators?: readonly { readonly operator: string }[];
  readonly specialParameters?: readonly { readonly name: string }[];
}

export interface CapturedShellSyntax {
  readonly arrayKeys?: true;
  readonly indexedElementOperators?: true;
  readonly indexedDeclarations?: readonly "readonly"[];
  readonly listTerminators: readonly Readonly<{ operator: "&" }>[];
  readonly specialParameters: readonly Readonly<{ name: "!" }>[];
}

const capturedSyntax = new WeakSet<object>();

function indexedDeclarations(input: unknown): readonly "readonly"[] {
  if (input === undefined) return Object.freeze([]);
  if (!Array.isArray(input) || input.length > 1 || Reflect.ownKeys(input).some(name => name !== "length" && name !== "0")) {
    throw new TypeError("Invalid or duplicate indexed declarations");
  }
  if (!input.length) return Object.freeze([]);
  const slot = Object.getOwnPropertyDescriptor(input, "0");
  if (!slot || !("value" in slot) || slot.value !== "readonly") throw new TypeError("Invalid indexed declaration");
  return Object.freeze(["readonly"]);
}

function syntaxEntries<Key extends string, Value extends string>(input: unknown, key: Key, allowed: Value): readonly Readonly<Record<Key, Value>>[] {
  if (input === undefined) return Object.freeze([]);
  if (!Array.isArray(input) || input.length > 1 || Reflect.ownKeys(input).some(name => name !== "length" && name !== "0")) {
    throw new TypeError("Invalid or duplicate shell syntax declarations");
  }
  const entries: Readonly<Record<Key, Value>>[] = [];
  for (let index = 0; index < input.length; index++) {
    const slot = Object.getOwnPropertyDescriptor(input, String(index));
    const entry: unknown = slot && "value" in slot ? slot.value : undefined;
    if (!entry || typeof entry !== "object" || Reflect.ownKeys(entry).length !== 1) throw new TypeError("Invalid shell syntax declaration");
    const property = Object.getOwnPropertyDescriptor(entry, key);
    if (!property || !("value" in property) || property.value !== allowed) throw new TypeError("Invalid or reserved shell syntax declaration");
    entries.push(Object.freeze({ [key]: allowed }) as Readonly<Record<Key, Value>>);
  }
  return Object.freeze(entries);
}

export function captureShellSyntax(declarations: ShellSyntaxDeclarations = defaultSyntax): CapturedShellSyntax {
  if (!declarations || typeof declarations !== "object" || Array.isArray(declarations)) throw new TypeError("Invalid shell syntax declarations");
  if (capturedSyntax.has(declarations)) return declarations as CapturedShellSyntax;
  const prototype: unknown = Object.getPrototypeOf(declarations);
  if (prototype !== null && prototype !== Object.prototype) throw new TypeError("Invalid shell syntax declarations");
  const properties = Object.getOwnPropertyDescriptors(declarations);
  if (Reflect.ownKeys(properties).some(key => key !== "listTerminators" && key !== "specialParameters" && key !== "arrayKeys" && key !== "indexedDeclarations" && key !== "indexedElementOperators")
    || Object.values(properties).some(property => !("value" in property))) throw new TypeError("Invalid shell syntax declarations");
  if (properties.arrayKeys && properties.arrayKeys.value !== true) throw new TypeError("Invalid shell syntax capability");
  if (properties.indexedElementOperators && properties.indexedElementOperators.value !== true) throw new TypeError("Invalid shell syntax capability");
  const indexed = indexedDeclarations(properties.indexedDeclarations?.value);
  const syntax: CapturedShellSyntax = Object.freeze({
    listTerminators: syntaxEntries(properties.listTerminators?.value, "operator", "&"),
    specialParameters: syntaxEntries(properties.specialParameters?.value, "name", "!"),
    ...(properties.arrayKeys ? { arrayKeys: true as const } : {}),
    ...(properties.indexedElementOperators ? { indexedElementOperators: true as const } : {}),
    ...(indexed.length ? { indexedDeclarations: indexed } : {}),
  });
  capturedSyntax.add(syntax);
  return syntax;
}

const defaultSyntax = captureShellSyntax({});

export type WordPart =
  | { kind: "text"; value: string; quoted: boolean; byteValue?: ByteShellValue }
  | { kind: "arithmetic"; expression: ArithmeticProgram; source: string; line: number; quoted: boolean }
  | { kind: "variable"; name: string; nounsetName?: string; quoted: boolean; line?: number; indirect?: boolean; specialParameter?: CapturedShellSyntax["specialParameters"][number]; prefixNames?: "*" | "@"; keys?: boolean; transform?: "Q" | "E" | "a" | "A" | "K" | "k" | "P" | "u" | "U" | "L"; length?: boolean; operator?: string; alternate?: Word; replacement?: Word; substring?: { offset: Word; length?: Word; source: string } }
  | { kind: "failed-substitution"; diagnostic: string; quoted: boolean }
  | { kind: "failed-parameter"; source: string; line: number; quoted: boolean }
  | { kind: "compound-substitution-eof"; line: number; quoted: boolean }
  | { kind: "quote-substitution-eof"; quote: string; line: number; quoted: boolean }
  | { kind: "token-substitution-error"; token: string; source: string; line: number; quoted: boolean }
  | { kind: "substitution"; form?: "backtick" | "dollar-parenthesis"; script: Script; line: number; sourceLine?: number; quoted: boolean }
  | { kind: "process-substitution"; direction: "<" | ">"; script: Script; line: number; sourceLine?: number; quoted: boolean };

export interface Word {
  readonly parts: WordPart[];
  readonly offset: number;
  readonly plain?: string;
  readonly spelling?: string;
  readonly printedNewlines?: number;
}

// Syntax provenance is private to the exact AST node, including for reflection.
export const compoundEntryWords = new WeakMap<ArrayEntry, Word>();
export const expansionSpellings = new WeakMap<WordPart, { source: string; start: number; end: number; ansi?: boolean }>();
const documentValues = new WeakMap<HereDocument, ReadonlyMap<number, ByteShellValue>>();
const literalDocuments = new WeakSet<HereDocument>();
const documentDelimiters = new WeakMap<HereDocument, Uint8Array>();
// Keep the unexpanded source so function invocations can observe current aliases.
const substitutionSources = new WeakMap<Script, {
  source: string;
  depth: number;
  lineOffset: number;
  byteLocale: boolean;
  ordinaryBacktick: boolean;
  sourceValues: ReadonlyMap<number, ByteShellValue> | undefined;
  byteSource: boolean;
  syntax: CapturedShellSyntax;
  extglob: boolean;
  hadAliases: boolean;
}>();

export function refreshSubstitutionAliases(script: Script, budget: ParseBudget, aliases?: ReadonlyMap<string, string>): Script {
  const saved = substitutionSources.get(script);
  if (!saved || !saved.hadAliases && !aliases?.size) return script;
  return parseSource(saved.source, saved.depth, [], saved.lineOffset, saved.byteLocale, budget, saved.ordinaryBacktick, saved.sourceValues, saved.byteSource, saved.syntax, aliases, saved.extglob);
}

export function substitutionSource(script: Script): string | undefined {
  return substitutionSources.get(script)?.source;
}

interface Token {
  kind: "word" | "operator" | "end";
  value: string;
  offset: number;
  end: number;
  word?: Word;
  document?: HereDocument;
}

export interface HereDocument {
  readonly delimiter: string;
  readonly quoted: boolean;
  readonly stripTabs: boolean;
  readonly offset: number;
  readonly depth: number;
  body: string;
  endLine: number;
  readonly byteSource?: boolean;
}

const hereDocumentSyntax = new WeakMap<HereDocument, CapturedShellSyntax>();
const parsedDocuments = new WeakMap<HereDocument, {
  body: string;
  depth: number;
  byteSource: boolean | undefined;
  line: number;
  byteLocale: boolean;
  syntax: CapturedShellSyntax;
  extglob: boolean;
  maxSyntaxDepth: number;
  steps: { word: Word | undefined; units: number }[];
}>();

export class HereDocumentSyntaxError extends Error {
  constructor(readonly diagnostic: string) { super(diagnostic); }
}

export interface Redirect {
  readonly descriptor: number | string;
  readonly operator: string;
  readonly target: Word;
  readonly move?: boolean;
  readonly document?: HereDocument;
  readonly line?: number;
  readonly implicitPipeline?: boolean;
  readonly explicitDescriptor?: boolean;
}

export interface CaseClause {
  readonly patterns: Word[];
  readonly body: Script;
  readonly terminator: ";;" | ";&" | ";;&" | "esac";
}

export type Command = (
  | { kind: "simple"; words: Word[] }
  | { kind: "subshell"; body: Script }
  | { kind: "group"; body: Script }
  | { kind: "if"; branches: { condition: Script; body: Script }[]; otherwise?: Script }
  | { kind: "case"; subject: Word; clauses: CaseClause[] }
  | { kind: "while"; condition: Script; body: Script }
  | { kind: "until"; condition: Script; body: Script }
  | { kind: "for"; name: string; words?: Word[]; body: Script }
  | { kind: "select"; name: string; words?: Word[]; body: Script }
  | { kind: "arithmetic-for"; expressions: readonly [ArithmeticProgram | undefined, ArithmeticProgram | undefined, ArithmeticProgram | undefined]; body: Script }
  | { kind: "function"; name: string; body: Command }
  | { kind: "coproc"; name: string; body: Command }
  | { kind: "arithmetic"; expression: ArithmeticProgram; source: string }
  | { kind: "conditional"; expression: ConditionalExpression; source: string }
) & { redirects: Redirect[]; line?: number; sourceName?: string; sourceFile?: string; byteLocale?: boolean };

function isSelfDelimitingCompound(command: Command | undefined): boolean {
  if (!command || command.redirects.length > 0) return false;
  if (command.kind === "function" || command.kind === "coproc") return isSelfDelimitingCompound(command.body);
  return command.kind !== "simple" && command.kind !== "arithmetic" && command.kind !== "conditional";
}

export interface Pipeline {
  readonly commands: Command[];
  readonly negate: boolean;
  readonly timing?: "default" | "portable";
}

export interface AndOr {
  readonly pipelines: Pipeline[];
  readonly operators: ("&&" | "||")[];
  readonly terminator?: Readonly<{ operator: "&"; offset: number; line: number }>;
}

export interface Script {
  readonly lists: AndOr[];
  readonly warnings?: readonly string[];
  readonly line?: number;
  readonly printedLines?: ReadonlyMap<Command, number>;
  readonly printedNewlines?: number;
}

const scriptSeparators = new WeakMap<readonly AndOr[], readonly boolean[]>();
const functionLayouts = new WeakMap<Script, ReadonlyMap<Command, number> | undefined>();

const detachedFunctionSyntax = new WeakSet<object>();

// Functions outlive their defining script, including through session AST caches.
// Keep node identities (and private syntax metadata), but own their source text.
function detachFunctionSyntax(command: Command): void {
  const pending: object[] = [command];
  while (pending.length) {
    const node = pending.pop()!;
    if (detachedFunctionSyntax.has(node)) continue;
    detachedFunctionSyntax.add(node);
    const spelling = expansionSpellings.get(node as WordPart);
    if (spelling) {
      spelling.source = spelling.source.slice(spelling.start, spelling.end);
      spelling.start = 0;
      spelling.end = spelling.source.length;
      pending.push(spelling);
    }
    const substitution = substitutionSources.get(node as Script);
    if (substitution) pending.push(substitution);
    const entryWord = compoundEntryWords.get(node as ArrayEntry);
    if (entryWord) pending.push(entryWord);
    // Array assignments and selectors are non-enumerable syntax properties.
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(node))) {
      const value: unknown = descriptor.value;
      if (typeof value === "string" && descriptor.writable) {
        (node as Record<string, unknown>)[key] = value.split("").join("");
      } else if (value && typeof value === "object" && !ArrayBuffer.isView(value)) {
        pending.push(value);
      }
    }
  }
}

export function functionReprintedLines(script: Script): ReadonlyMap<Command, number> | undefined {
  if (functionLayouts.has(script)) return functionLayouts.get(script);
  const lines = new Map<Command, number>();
  let line = 1;
  let found = false;
  let endedWithDocument = false;
  function words(values: readonly Word[]): boolean {
    for (const word of values) {
      if (word.printedNewlines === undefined) return false;
      line += word.printedNewlines;
    }
    return true;
  }
  function redirects(values: readonly Redirect[]): boolean {
    if (!values.length) return true;
    endedWithDocument = false;
    if (!words(values.map(redirect => redirect.target))) return false;
    const documents = values.flatMap(redirect => redirect.document ? [redirect.document] : []);
    if (documents.length) {
      line++;
      for (const document of documents) {
        line += document.body.split("\n").length - 1 + document.delimiter.split("\n").length;
      }
      endedWithDocument = true;
    }
    return true;
  }
  function commands(body: Script, inFunction: boolean): boolean {
    const separators = scriptSeparators.get(body.lists);
    if (!separators) return false;
    for (let index = 0; index < body.lists.length; index++) {
      for (const pipeline of body.lists[index]!.pipelines) {
        for (const command of pipeline.commands) if (!visit(command, inFunction)) return false;
      }
      if (index < body.lists.length - 1) {
        line += endedWithDocument ? Number(inFunction || separators[index]) : Number(separators[index]) + Number(inFunction);
        endedWithDocument = false;
      }
    }
    return true;
  }
  function conditional(expression: ConditionalExpression): boolean {
    switch (expression.kind) {
      case "nonempty": case "unary": return words([expression.operand]);
      case "binary": return words([expression.left, expression.right]);
      case "not": return conditional(expression.operand);
      case "and": case "or": return conditional(expression.left) && conditional(expression.right);
    }
  }
  function visit(command: Command, inFunction: boolean): boolean {
    lines.set(command, line);
    if (command.kind === "simple") {
      if (command.words.length) {
        const firstNewlines = command.words[0]!.printedNewlines;
        if (firstNewlines === undefined) return false;
        lines.set(command, line + firstNewlines);
      }
      if (!words(command.words)) return false;
    } else if (command.kind === "function") {
      found = true;
      line += 2;
      if (command.body.kind === "group") {
        lines.set(command.body, line - 1);
        if (!commands(command.body.body, true)) return false;
        line++;
        endedWithDocument = false;
        if (!redirects(command.body.redirects)) return false;
      } else {
        if (!visit(command.body, true)) return false;
        line++;
        endedWithDocument = false;
      }
    } else if (command.kind === "group" || command.kind === "subshell") {
      const expanded = inFunction && command.kind === "group";
      line += Number(expanded);
      if (!commands(command.body, inFunction)) return false;
      line += Number(expanded);
      endedWithDocument = false;
    } else if (command.kind === "if") {
      for (let index = 0; index < command.branches.length; index++) {
        if (index) line += 2;
        const branch = command.branches[index]!;
        if (!commands(branch.condition, inFunction)) return false;
        line++;
        endedWithDocument = false;
        if (!commands(branch.body, inFunction)) return false;
      }
      if (command.otherwise) {
        line += 2;
        if (!commands(command.otherwise, inFunction)) return false;
      }
      line += command.branches.length;
    } else if (command.kind === "for") {
      if (command.words && !words(command.words)) return false;
      line += 2;
      if (!commands(command.body, inFunction)) return false;
      line++;
    } else if (command.kind === "while" || command.kind === "until") {
      if (!commands(command.condition, inFunction)) return false;
      line++;
      endedWithDocument = false;
      if (!commands(command.body, inFunction)) return false;
      line++;
    } else if (command.kind === "arithmetic") {
      line += command.source.split("\n").length - 1;
    } else if (command.kind === "conditional") {
      if (!conditional(command.expression)) return false;
    } else if (command.kind === "case") {
      if (!words([command.subject])) return false;
      for (let index = 0; index < command.clauses.length; index++) {
        if (index) line++;
        const clause = command.clauses[index]!;
        if (!words(clause.patterns)) return false;
        line++;
        if (!commands(clause.body, inFunction)) return false;
        line++;
      }
      line++;
    } else return false;
    return redirects(command.redirects);
  }
  const result = commands(script, false) && found ? lines : undefined;
  functionLayouts.set(script, result);
  return result;
}

function printedSimpleLines(lists: readonly AndOr[], separators: readonly boolean[], budget: ParseBudget): Pick<Script, "printedLines" | "printedNewlines"> {
  budget.admit();
  const printedLines = new Map<Command, number>();
  let line = 1;
  for (let index = 0; index < lists.length; index++) {
    for (const pipeline of lists[index]!.pipelines) for (const command of pipeline.commands) {
      if (command.kind !== "simple" || !command.words.length || command.redirects.some(redirect => redirect.document)) return {};
      const words = [...command.words, ...command.redirects.map(redirect => redirect.target)];
      if (words.some(word => word.printedNewlines === undefined)) return {};
      printedLines.set(command, line + command.words[0]!.printedNewlines!);
      for (const word of words) line += word.printedNewlines!;
    }
    if (index < lists.length - 1 && separators[index]) line++;
  }
  return { printedLines, printedNewlines: line - 1 };
}

// A checkpoint owns only complete lists at a consumed lexical boundary. The
// caller keeps it for one growing stdin unit, then discards it before execution.
export type ShellInputProgress = Map<number, {
  lists: AndOr[];
  separators: boolean[];
  count: number;
  line: number;
  current: Token;
  position: number;
  hasFunction: boolean;
  printedNewlineReduction: number;
  unprintedWords: number;
  warnings: string[];
  script?: Script;
}>;

class IncompleteShellInput extends Error {}
class CompoundListEofError extends ShellSyntaxError {}

class Lexer {
  position = 0;
  operandDepth = 0;
  printedNewlineReduction = 0;
  unprintedWords = 0;
  delimiterOperator: string | undefined;
  conditional = false;
  inComment = false;
  conditionalPattern: "pattern" | "regex" | undefined;
  braceReplay?: ReadonlyMap<number, ShellValue>;
  completionWordList = false;
  expandedSubscript = false;
  readonly hasBrace: boolean;
  readonly singleLine: boolean;
  readonly documents: HereDocument[] = [];
  readonly sourceValueOffsets?: readonly number[];
  constructor(readonly budget: ParseBudget, readonly source: string, readonly depth: number, readonly warnings: string[] = [], readonly lineOffset = 0, readonly byteLocale = false, readonly documentLine?: number, readonly partial = false, readonly lineIndex: SourceLineIndex | undefined = source.includes("\n") ? new SourceLineIndex(source, budget) : undefined, readonly sourceOffset = 0, readonly ordinaryBacktick = false, readonly sourceValues?: ReadonlyMap<number, ByteShellValue>, readonly byteSource = false, readonly syntax: CapturedShellSyntax = defaultSyntax, readonly aliases?: ReadonlyMap<string, string>, readonly extglob = false) {
    if (depth > this.budget.maxSyntaxDepth) throw new ShellSyntaxError(`Syntax nesting exceeds ${this.budget.maxSyntaxDepth}`, 0);
    // Partial input can acquire braces and newlines on the next read. Keep
    // spelling provenance from the start and avoid rescanning its whole prefix.
    // Nested slices share line positions, but have their own brace/newline presence.
    this.hasBrace = partial || (lineIndex?.source === source ? lineIndex.hasBrace : source.includes("{"));
    this.singleLine = !partial && !(lineIndex?.source === source ? lineIndex.hasNewline : source.includes("\n"));
    if (sourceValues?.size) {
      this.budget.admit(sourceValues.size);
      this.sourceValueOffsets = [...sourceValues.keys()].sort((a, b) => a - b);
    }
  }

  plainEnd(position: number): number {
    const offsets = this.sourceValueOffsets;
    if (!offsets) return this.source.length;
    // Nested lexers share absolute byte offsets; lookahead can rewind position.
    const absolute = this.sourceOffset + position;
    let start = 0;
    let end = offsets.length;
    while (start < end) {
      const middle = Math.floor((start + end) / 2);
      if (offsets[middle]! < absolute) start = middle + 1;
      else end = middle;
    }
    return Math.min(this.source.length, (offsets[start] ?? Infinity) - this.sourceOffset);
  }

  lineAt(position: number): number {
    if (this.singleLine) {
      this.budget.admit(0);
      return this.lineOffset + 1;
    }
    return this.lineOffset + this.lineIndex!.lineAt(this.sourceOffset + position) - this.lineIndex!.lineAt(this.sourceOffset) + 1;
  }

  error(message: string, unclosedQuote?: { quote: string; line: number }): never {
    throw new ShellSyntaxError(message, this.position, 2, undefined, unclosedQuote);
  }

  next(): Token {
    this.budget.admit();
    while (this.position < this.source.length) {
      const current = this.source[this.position]!;
      if (this.inComment || current === "#") {
        const newline = this.source.indexOf("\n", this.position);
        this.position = newline < 0 ? this.source.length : newline;
        this.inComment = this.position === this.source.length;
        if (this.inComment) break;
      } else if (current === " " || current === "\t" || this.conditional && current === "\n") {
        this.position++;
      } else if (current === "\\" && this.source[this.position + 1] === "\n") {
        this.position += 2;
      } else break;
    }
    const offset = this.position;
    if (offset === this.source.length) {
      if (this.partial) throw new IncompleteShellInput();
      this.readDocuments();
      return { kind: "end", value: "", offset, end: offset };
    }
    let operator: string | undefined;
    let opEnd = offset;
    const c0 = this.source.charCodeAt(offset);
    const c1 = this.source.charCodeAt(offset + 1);
    const c2 = this.source.charCodeAt(offset + 2);
    if (c0 !== 92 && c1 !== 92 && c2 !== 92) {
      if (!this.conditionalPattern && (c0 === 59 || c0 === 10 || c0 === 124 || c0 === 38 || c0 === 40 || c0 === 41 || c0 === 60 || c0 === 62) && !((c0 === 60 || c0 === 62) && c1 === 40)) {
        if (c0 === 59) {
          if (c1 === 59) {
            if (c2 === 38) { operator = ";;&"; opEnd = offset + 3; }
            else { operator = ";;"; opEnd = offset + 2; }
          } else if (c1 === 38) { operator = ";&"; opEnd = offset + 2; }
          else { operator = ";"; opEnd = offset + 1; }
        } else if (c0 === 10) {
          operator = "\n"; opEnd = offset + 1;
        } else if (c0 === 124) {
          if (c1 === 124) { operator = "||"; opEnd = offset + 2; }
          else if (c1 === 38) { operator = "|&"; opEnd = offset + 2; }
          else { operator = "|"; opEnd = offset + 1; }
        } else if (c0 === 38) {
          if (c1 === 62) {
            if (c2 === 62) { operator = "&>>"; opEnd = offset + 3; }
            else { operator = "&>"; opEnd = offset + 2; }
          } else if (c1 === 38) { operator = "&&"; opEnd = offset + 2; }
          else { operator = "&"; opEnd = offset + 1; }
        } else if (c0 === 40) {
          operator = "("; opEnd = offset + 1;
        } else if (c0 === 41) {
          operator = ")"; opEnd = offset + 1;
        } else if (c0 === 60) {
          if (c1 === 60) {
            if (c2 === 60) { operator = "<<<"; opEnd = offset + 3; }
            else if (c2 === 45) { operator = "<<-"; opEnd = offset + 3; }
            else { operator = "<<"; opEnd = offset + 2; }
          } else if (c1 === 62) { operator = "<>"; opEnd = offset + 2; }
          else if (c1 === 38) { operator = "<&"; opEnd = offset + 2; }
          else { operator = "<"; opEnd = offset + 1; }
        } else if (c0 === 62) {
          if (c1 === 62) { operator = ">>"; opEnd = offset + 2; }
          else if (c1 === 38) { operator = ">&"; opEnd = offset + 2; }
          else if (c1 === 124) { operator = ">|"; opEnd = offset + 2; }
          else { operator = ">"; opEnd = offset + 1; }
        }
      }
    } else {
      let logical = "";
      let cursor = offset;
      const ends: number[] = [];
      while (cursor < this.source.length && logical.length < 3) {
        if (this.source.startsWith("\\\n", cursor)) { cursor += 2; continue; }
        logical += this.source[cursor++]!;
        ends.push(cursor);
      }
      operator = this.conditionalPattern || logical.startsWith("<(") || logical.startsWith(">(") ? undefined : /^(?:;;&|<<<|<<-|&>>|;&|&&|\|\||\|&|<>|>>|>&|<&|>\||<<|;;|&>|[;\n|&()<>])/u.exec(logical)?.[0];
      if (operator) opEnd = ends[operator.length - 1]!;
    }
    if (operator) {
      if (operator === "&" && !this.syntax.listTerminators.length) this.error(`Unsupported operator ${operator}`);
      this.position = opEnd;
      if (operator === "<<" || operator === "<<-") this.delimiterOperator = operator;
      if (operator === "\n") this.readDocuments();
      return { kind: "operator", value: operator, offset, end: this.position };
    }
    const delimiterOperator = this.delimiterOperator;
    this.delimiterOperator = undefined;
    if (!this.conditionalPattern && !delimiterOperator && !this.braceReplay) {
      const plainEnd = this.plainEnd(offset);
      let pPos = offset;
      while (pPos < plainEnd) {
        const c = this.source.charCodeAt(pPos);
        if (c <= 32 || c === 59 || c === 124 || c === 38 || c === 40 || c === 41 || c === 60 || c === 62 || c === 36 || c === 96 || c === 34 || c === 39 || c === 92 || c > 127) break;
        // Extended patterns need the full word scanner to own their parentheses.
        if ((c === 63 || c === 42 || c === 43 || c === 64 || c === 33) && this.source.charCodeAt(pPos + 1) === 40) break;
        pPos++;
      }
      if (pPos > offset && (pPos < plainEnd || pPos === this.source.length)) {
        const nextC = pPos < this.source.length ? this.source.charCodeAt(pPos) : 0;
        if (pPos === this.source.length || nextC === 32 || nextC === 9 || nextC === 10 || nextC === 59 || nextC === 124 || nextC === 38 || nextC === 40 || nextC === 41 || ((nextC === 60 || nextC === 62) && this.source.charCodeAt(pPos + 1) !== 40)) {
          this.budget.admit(3);
          // Literal values can outlive the script in session variables.
          const str = sliceScalarString(this.source, offset, pPos);
          this.position = pPos;
          const fastWord: Word = { parts: [{ kind: "text", value: str, quoted: false }], offset, printedNewlines: 0, plain: str, spelling: str };
          return { kind: "word", value: str, offset, end: pPos, word: fastWord };
        }
        if (nextC === 36 && this.singleLine && !this.hasBrace && this.source.charCodeAt(pPos - 1) === 61 && this.source.charCodeAt(pPos + 1) === 40 && this.source.charCodeAt(pPos + 2) === 40) {
          const arithEnd = arithmeticEnd(this.source, pPos + 3, true, this.budget.maxSyntaxDepth);
          if (arithEnd !== -1 && arithEnd + 2 <= plainEnd && this.source.charCodeAt(arithEnd + 1) === 41) {
            const afterArith = arithEnd + 2;
            const afterC = afterArith < this.source.length ? this.source.charCodeAt(afterArith) : 0;
            if (afterArith === this.source.length || afterC === 32 || afterC === 9 || afterC === 10 || afterC === 59 || afterC === 124 || afterC === 38 || afterC === 40 || afterC === 41 || ((afterC === 60 || afterC === 62) && this.source.charCodeAt(afterArith + 1) !== 40)) {
              this.budget.admit(4);
              const prefixStr = this.source.slice(offset, pPos);
              const arithSrc = this.source.slice(pPos + 3, arithEnd);
              const spelling = this.source.slice(offset, afterArith);
              this.position = afterArith;
              const fastWord: Word = {
                parts: [
                  { kind: "text", value: prefixStr, quoted: false },
                  { kind: "arithmetic", expression: prepareArithmetic(arithSrc, this.budget), source: arithSrc, line: this.lineOffset + 1, quoted: false },
                ],
                offset,
                printedNewlines: 0,
                spelling,
              };
              return { kind: "word", value: "", offset, end: afterArith, word: fastWord };
            }
          }
        }
      } else if (c0 === 34 && c1 === 36 && !this.hasBrace && ((c2 >= 65 && c2 <= 90) || (c2 >= 97 && c2 <= 122) || c2 === 95)) {
        let idEnd = offset + 3;
        while (idEnd < this.source.length) {
          const cc = this.source.charCodeAt(idEnd);
          if ((cc >= 65 && cc <= 90) || (cc >= 97 && cc <= 122) || (cc >= 48 && cc <= 57) || cc === 95) idEnd++;
          else break;
        }
        if (this.source.charCodeAt(idEnd) === 34) {
          const afterQ = idEnd + 1;
          const afterC = afterQ < this.source.length ? this.source.charCodeAt(afterQ) : 0;
          if (afterQ === this.source.length || afterC === 32 || afterC === 9 || afterC === 10 || afterC === 59 || afterC === 124 || afterC === 38 || afterC === 40 || afterC === 41 || ((afterC === 60 || afterC === 62) && this.source.charCodeAt(afterQ + 1) !== 40)) {
            this.budget.admit(4);
            const varName = this.source.slice(offset + 2, idEnd);
            const spelling = this.source.slice(offset, afterQ);
            this.position = afterQ;
            const fastWord: Word = {
              parts: [{ kind: "variable", name: varName, quoted: true, line: this.lineAt(offset) }],
              offset,
              printedNewlines: 0,
              spelling,
            };
            return { kind: "word", value: "", offset, end: afterQ, word: fastWord };
          }
        }
      }
    }
    const word = this.word(undefined, false, delimiterOperator !== undefined);
    if (this.position <= offset) this.error("Tokenizer made no progress");
    let document: HereDocument | undefined;
    if (delimiterOperator) {
      this.budget.admit();
      document = {
        delimiter: word.parts.map((part) => part.kind === "text" ? part.value : "").join(""),
        quoted: word.parts.some((part) => part.quoted), stripTabs: delimiterOperator === "<<-", offset,
        body: "", endLine: this.lineAt(offset), depth: this.depth, ...(this.byteSource ? { byteSource: true } : {}),
      };
      if (this.sourceValues?.size) {
        this.budget.admit(word.parts.length + 1);
        documentDelimiters.set(document, shellValueBytes(concatShellValues(word.parts.map(part => part.kind === "text" ? part.byteValue ?? part.value : ""))));
      }
      this.documents.push(document);
      hereDocumentSyntax.set(document, this.syntax);
    }
    this.budget.admit();
    (word as { spelling?: string }).spelling = this.source.slice(offset, this.position);
    return document ? { kind: "word", value: word.plain ?? "", offset, end: this.position, word, document } : { kind: "word", value: word.plain ?? "", offset, end: this.position, word };
  }

  readDocuments(): void {
    for (const document of this.documents.splice(0)) {
      let body = "";
      const bodyValues = this.sourceValues ? new Map<number, ByteShellValue>() : undefined;
      let terminated = false;
      while (this.position < this.source.length) {
        let line = "";
        let start = this.position;
        const lineValues = this.sourceValues ? new Map<number, ByteShellValue>() : undefined;
        while (this.position < this.source.length) {
          const opaque = this.sourceValues?.get(this.sourceOffset + this.position);
          if (opaque !== undefined) { this.budget.admit(); lineValues!.set(line.length + this.position - start, opaque); }
          const current = this.source[this.position++]!;
          if (!document.quoted && current === "\\" && this.position < this.source.length) {
            const escaped = this.sourceValues?.get(this.sourceOffset + this.position);
            const next = this.source[this.position++]!;
            if (next === "\n") {
              line += this.source.slice(start, this.position - 2);
              start = this.position;
            } else if (escaped !== undefined) {
              this.budget.admit();
              lineValues!.set(line.length + this.position - start - 1, escaped);
            }
          } else if (current === "\n") {
            line += this.source.slice(start, this.position - 1);
            start = this.position;
            break;
          }
        }
        line += this.source.slice(start, this.position);
        const stripped = document.stripTabs ? line.replace(/^\t+/u, "") : line;
        const delimiter = documentDelimiters.get(document);
        let matches = stripped === document.delimiter;
        if (delimiter) {
          const fragments: ShellValue[] = [];
          let start = line.length - stripped.length;
          for (const [position, value] of lineValues ?? []) {
            this.budget.admit(3);
            if (position > start) fragments.push(line.slice(start, position));
            fragments.push(value);
            start = position + 1;
          }
          this.budget.admit(3);
          fragments.push(line.slice(start));
          const bytes = shellValueBytes(concatShellValues(fragments));
          matches = bytes.length === delimiter.length;
          for (let position = 0; matches && position < bytes.length; position++) {
            if (position % 128 === 0) this.budget.admit();
            matches = bytes[position] === delimiter[position];
          }
        }
        if (matches) {
          terminated = true;
          break;
        }
        for (const [position, value] of lineValues ?? []) {
          this.budget.admit();
          bodyValues!.set(body.length + position - (line.length - stripped.length), value);
        }
        body += stripped + "\n";
      }
      if (!terminated && this.partial) throw new IncompleteShellInput();
      if (!terminated) this.warnings.push(`here-document at offset ${document.offset} delimited by end-of-file (wanted ${JSON.stringify(document.delimiter)})`);
      document.body = body;
      if (!document.quoted && !bodyValues?.size && !body.includes("$") && !body.includes("`") && !body.includes("\\")) {
        this.budget.admit();
        literalDocuments.add(document);
      }
      if (bodyValues?.size) documentValues.set(document, bodyValues);
      document.endLine = this.lineAt(Math.max(0, this.position - 1));
    }
  }

  *documentWords(): Generator<Word> {
    let text = "";
    while (this.position < this.source.length) {
      const current = this.source[this.position]!;
      const opaque = this.sourceValues?.get(this.sourceOffset + this.position);
      if (opaque !== undefined) {
        if (text) { this.budget.admit(2); yield { offset: 0, parts: [{ kind: "text", value: text, quoted: true, ...(this.byteSource ? { byteValue: shellValueFromBytes(latin1Bytes(text)) } : {}) }] }; text = ""; }
        this.budget.admit(2);
        yield { offset: this.position++, parts: [{ kind: "text", value: shellValueText(opaque), byteValue: opaque, quoted: true }] };
      } else if (current === "$" || current === "`") {
        if (text) { this.budget.admit(2); yield { offset: 0, parts: [{ kind: "text", value: text, quoted: true, ...(this.byteSource ? { byteValue: shellValueFromBytes(latin1Bytes(text)) } : {}) }] }; text = ""; }
        const offset = this.position;
        this.budget.admit();
        const parts: WordPart[] = [];
        try { this.expansion(parts, true); }
        catch (error) {
          if (!(error instanceof ShellSyntaxError) || /nesting|exceeds/u.test(error.reason)) throw error;
          if (this.source.startsWith("${", offset)) throw new HereDocumentSyntaxError(`shell: line ${this.documentLine}: ${this.source}: bad substitution\n`);
          if (current === "`") throw new HereDocumentSyntaxError(`shell: line ${this.documentLine}: bad substitution: no closing "\`" in ${this.source.slice(offset)}\n`);
          if (this.source.startsWith("$((", offset) && error.reason === "Unterminated arithmetic expression") throw new HereDocumentSyntaxError(`shell: line ${this.documentLine}: bad substitution: no closing \`)' in ${this.source}\n`);
          throw new HereDocumentSyntaxError(`shell: line ${this.documentLine}: ${error.message}\n`);
        }
        yield { offset, parts };
      } else if (current === "\\" && /[$`\\]/u.test(this.source[this.position + 1] ?? "")) {
        text += this.source[this.position + 1]!;
        this.position += 2;
      } else {
        text += current;
        this.position++;
      }
      if (text.length >= 1024) { this.budget.admit(2); yield { offset: 0, parts: [{ kind: "text", value: text, quoted: true, ...(this.byteSource ? { byteValue: shellValueFromBytes(latin1Bytes(text)) } : {}) }] }; text = ""; }
    }
    if (text) { this.budget.admit(2); yield { offset: 0, parts: [{ kind: "text", value: text, quoted: true, ...(this.byteSource ? { byteValue: shellValueFromBytes(latin1Bytes(text)) } : {}) }] }; }
  }

  documentSubstitutionError(source: string, error: ShellSyntaxError, backtick = false): HereDocumentSyntaxError {
    const line = this.documentLine! + source.slice(0, error.offset).split("\n").length;
    if (error.offset >= source.length) {
      return new HereDocumentSyntaxError(backtick
        ? `shell: command substitution: line ${line}: syntax error: unexpected end of file\n`
        : `shell: command substitution: line ${line}: unexpected EOF while looking for matching \`)'\n`);
    }
    const token = /^[;&|()<>]|^[^\s;&|()<>]+/u.exec(source.slice(error.offset))?.[0] ?? "newline";
    const sourceLine = source.split("\n")[source.slice(0, error.offset).split("\n").length - 1] ?? "";
    return new HereDocumentSyntaxError(`shell: command substitution: line ${line}: syntax error near unexpected token \`${token}'\nshell: command substitution: line ${line}: \`${sourceLine}'\n`);
  }

  literalExpansion(): ShellValue {
    const backtick = this.source[this.position] === "`";
    const opening = this.source[this.position + 1];
    if (!backtick && opening !== "(" && opening !== "{") return this.source[this.position++]!;
    let value = backtick ? "`" : `$${opening}`;
    const fragments: ShellValue[] = [];
    const append = (text: string, position: number): void => {
      const opaque = this.sourceValues?.get(this.sourceOffset + position);
      if (opaque === undefined) value += text;
      else {
        this.budget.admit(2);
        fragments.push(value, opaque);
        value = "";
      }
    };
    this.position += backtick ? 1 : 2;
    const closers = [backtick ? "`" : opening === "(" ? ")" : "}"];
    let quote = "";
    while (this.position < this.source.length) {
      const current = this.source[this.position++]!;
      if (current === "\\" && quote !== "'") {
        const next = this.source[this.position++];
        if (next === undefined) this.error("Trailing delimiter escape");
        if (next !== "\n") {
          if (quote === '"' && !/[$`"\\]/u.test(next)) value += current;
          append(next, this.position - 1);
        }
      } else if (quote) {
        if (current === quote) quote = "";
        else append(current, this.position - 1);
      } else if (current === "'" || current === '"') quote = current;
      else {
        append(current, this.position - 1);
        if (current === closers.at(-1)) {
          closers.pop();
          if (!closers.length) {
            if (!fragments.length) return value;
            this.budget.admit();
            fragments.push(value);
            return concatShellValues(fragments);
          }
        } else if ((current === "(" && (closers.at(-1) === ")" || this.source[this.position - 2] === "$"))
          || (current === "{" && (closers.at(-1) === "}" || this.source[this.position - 2] === "$"))) {
          closers.push(current === "(" ? ")" : "}");
          if (closers.length + this.depth > this.budget.maxSyntaxDepth) this.error(`Syntax nesting exceeds ${this.budget.maxSyntaxDepth}`);
        }
      }
    }
    this.error("Unterminated delimiter expansion syntax");
  }

  word(terminator?: string, enclosingQuoted = false, literal = false, arithmetic = false, arithmeticExpansion = false, assignmentSubscriptEnd = -1): Word {
    this.budget.admit();
    const offset = this.position;
    const reduction = this.printedNewlineReduction;
    const unprinted = this.unprintedWords;
    const parts: WordPart[] = [];
    let parentheses = 0;
    let brackets = 0;
    let conditionals = 0;
    let alternateSingleQuoted = false;
    let patternParentheses = 0;
    let regexBracket = false;
    let regexBracketFirst = false;
    let regexBracketNegation = false;
    let regexClass = "";
    const conditionalPattern = terminator === undefined ? this.conditionalPattern : undefined;
    let plain = true;
    const text = (value: ShellValue, quoted: boolean, synthetic = false, start = this.position, end = start + shellValueText(value).length, ansi = false) => {
      if (this.byteSource && typeof value === "string" && [...value].some(character => character.charCodeAt(0) > 127)) value = shellValueFromBytes(latin1Bytes(value));
      const projection = shellValueText(value);
      if (conditionalPattern === "regex" && regexBracket && quoted && projection.length) { regexBracketFirst = false; regexBracketNegation = false; }
      const previous = parts.at(-1);
      if (previous?.kind === "text" && previous.quoted === quoted && !previous.byteValue && typeof value === "string" && !ansi && !expansionSpellings.get(previous)?.ansi) {
        previous.value += value;
        const spelling = expansionSpellings.get(previous);
        if (spelling) spelling.end = end;
        if (!synthetic) setQuoteMarker(previous, false);
      } else {
        this.budget.admit();
        const part: WordPart = typeof value === "string" ? { kind: "text", value: projection, quoted } : { kind: "text", value: projection, quoted, byteValue: value };
        if (synthetic) setQuoteMarker(part, true);
        if ((quoted || ansi) && this.documentLine === undefined) {
          this.budget.admit();
          if (this.hasBrace || ansi) expansionSpellings.set(part, ansi ? { source: this.source, start, end, ansi: true } : { source: this.source, start, end });
        }
        parts.push(part);
      }
    };
    while (this.position < this.source.length) {
      const current = this.source[this.position]!;
      const opaque = this.braceReplay?.get(this.position) ?? this.sourceValues?.get(this.sourceOffset + this.position);
      if (opaque !== undefined) { plain = false; text(opaque, enclosingQuoted); this.position++; continue; }
      if (conditionalPattern) {
        if (patternParentheses === 0 ? /[ \t\n;]/u.test(current) : current === "\n") break;
        const bracketMaterial = conditionalPattern === "regex" && (regexBracket || current === "[");
        if (bracketMaterial) {
          if (!regexBracket) { regexBracket = true; regexBracketFirst = true; regexBracketNegation = true; }
          else if (regexClass) {
            if (current === "]" && this.source[this.position - 1] === regexClass) regexClass = "";
          } else if (current === "[" && [":", ".", "="].includes(this.source[this.position + 1] ?? "")) { regexClass = this.source[this.position + 1]!; regexBracketFirst = false; }
          else if (current === "]" && !regexBracketFirst) regexBracket = false;
          else if (current === "^" && regexBracketFirst && regexBracketNegation) regexBracketNegation = false;
          else { regexBracketFirst = false; regexBracketNegation = false; }
        } else if (current === "(" && (conditionalPattern === "regex" || patternParentheses > 0 || "?*+@!".includes(this.source[this.position - 1] ?? " "))) {
          if (++patternParentheses > this.budget.maxSyntaxDepth) this.error(`Conditional syntax nesting exceeds ${this.budget.maxSyntaxDepth}`);
        } else if (current === ")" && patternParentheses > 0) patternParentheses--;
        else if (/[()<>]/u.test(current) || patternParentheses === 0 && (this.source.startsWith("&&", this.position) || this.source.startsWith("||", this.position))) break;
      } else if (terminator) {
        if (terminator.includes("]") && current === "[") {
          if (++brackets > this.budget.maxSyntaxDepth) this.error(`Subscript syntax nesting exceeds ${this.budget.maxSyntaxDepth}`);
        } else if (current === "]" && brackets > 0) brackets--;
        else if (!alternateSingleQuoted && terminator.includes(current) && (!arithmetic || current !== ":" || parentheses === 0 && conditionals === 0)) break;
      } else if (!this.braceReplay && this.position > assignmentSubscriptEnd) {
        if (!enclosingQuoted && !literal && current === "(" && (patternParentheses > 0 || (
          this.position > offset
          && "?*+@!".includes(this.source[this.position - 1] ?? " ")
          && (this.position - 1 === offset || this.source[this.position - 2] !== "\\")
          && !(this.source[this.position + 1] === ")" && /^\(\)\s*(?:\{|\(|if\b|case\b|while\b|until\b|for\b|select\b|\[\[)/u.test(this.source.slice(this.position)))
          && this.hasClosingExtglobParen(this.position)
        ))) {
          if (!this.extglob) this.error("syntax error near unexpected token `('");
          if (++patternParentheses > this.budget.maxSyntaxDepth) this.error(`Syntax nesting exceeds ${this.budget.maxSyntaxDepth}`);
        } else if (!enclosingQuoted && !literal && current === ")" && patternParentheses > 0) {
          patternParentheses--;
        } else if (patternParentheses > 0) {
          if (current === "\n") break;
        } else if (/[ \t\n;|&()<>]/u.test(current) && !(!enclosingQuoted && !literal && (current === "<" || current === ">") && this.source[this.position + 1] === "(")) {
          break;
        }
      }
      if ((current === "<" || current === ">") && this.source[this.position + 1] === "(" && !enclosingQuoted && !literal) {
        plain = false;
        const direction = current;
        const line = this.documentLine ?? this.lineAt(this.position);
        const start = this.position + 2;
        let nested: Parser;
        let script: Script;
        try {
          this.budget.admit();
          nested = new Parser(this.budget, this.source.slice(start), this.depth + this.operandDepth + 1, this.warnings, this.lineAt(start) - 1, undefined, this.byteLocale, false, this.lineIndex, this.sourceOffset + start, false, this.sourceValues, this.byteSource, this.syntax, this.aliases, this.extglob);
          script = nested.script(new Set([")"]));
        } catch (error) {
          if (this.documentLine !== undefined && error instanceof ShellSyntaxError && !/nesting|exceeds/u.test(error.reason)) throw this.documentSubstitutionError(this.source.slice(start), error);
          if (error instanceof ShellSyntaxError && !/Unterminated|nesting|exceeds/u.test(error.reason)) throw new ShellSyntaxError(error.reason, start + error.offset, 127);
          throw error;
        }
        if (nested.current.value !== ")") {
          if (this.documentLine !== undefined) throw this.documentSubstitutionError(this.source.slice(start), new ShellSyntaxError("Unterminated process substitution", nested.current.offset));
          this.error("Unterminated process substitution");
        }
        if (nested.lexer.documents.length) this.error("Here-document requires a newline before closing process substitution");
        this.position = start + nested.current.end;
        if (script.printedNewlines === undefined) this.unprintedWords++;
        else this.printedNewlineReduction += this.lineAt(this.position - 1) - this.lineAt(start) - script.printedNewlines;
        this.retainSubstitutionSource(script, this.source.slice(start, this.position - 1), this.lineAt(start) - 1, this.sourceOffset + start);
        parts.push({ kind: "process-substitution", direction, script, line, sourceLine: script.line ?? line, quoted: true });
        continue;
      }
      if (this.expandedSubscript && !enclosingQuoted && current === "$" && ["'", '"'].includes(this.source[this.position + 1] ?? "")) {
        // Unset receives an expanded operand: remove its quotes without
        // treating dollar-prefixed quotes as fresh ANSI-C or locale syntax.
        text("$", false);
        this.position++;
      } else if (current === "$" && this.source[this.position + 1] === "'" && !enclosingQuoted) {
        plain = false;
        this.unprintedWords++;
        const start = this.position;
        const value = this.ansiWord();
        text(value, true, false, start, this.position, true);
      } else if (current === "'" && enclosingQuoted && terminator === "}" && !arithmetic) {
        // In double-quoted defaults, apostrophes protect closing braces but
        // remain literal and do not suppress parameter or command expansion.
        alternateSingleQuoted = !alternateSingleQuoted;
        text(current, true);
        this.position++;
      } else if (current === "'" && !enclosingQuoted) {
        plain = false;
        let end = this.source.indexOf("'", this.position + 1);
        if (end === -1) {
          if (!this.braceReplay && !this.completionWordList) this.error("Unterminated single quote", { quote: "'", line: this.lineAt(this.position) });
          end = this.source.length;
        }
        if (this.braceReplay?.size || this.sourceValues?.size) {
          let start = this.position + 1;
          for (let position = start; position < end; position++) {
            const opaque = this.braceReplay?.get(position) ?? this.sourceValues?.get(this.sourceOffset + position);
            if (opaque === undefined) continue;
            if (position > start) text(this.source.slice(start, position), true, false, start, position);
            text(opaque, true, false, position, position + 1);
            start = position + 1;
          }
          text(this.source.slice(start, end), true, false, start, end);
        } else text(this.source.slice(this.position + 1, end), true, false, this.position, Math.min(end + 1, this.source.length));
        this.position = Math.min(end + 1, this.source.length);
      } else if (current === '"' || (literal && current === "$" && this.source[this.position + 1] === '"' && !enclosingQuoted)) {
        plain = false;
        if (current === "$") this.position++;
        const quoteLine = this.lineAt(this.position);
        this.position++;
        text("", true, true, this.position - 1, this.position);
        const quoteParts = parts.length;
        let nameListing = false;
        while (this.position < this.source.length && this.source[this.position] !== '"') {
          const inner = this.source[this.position]!;
          const opaque = this.braceReplay?.get(this.position) ?? this.sourceValues?.get(this.sourceOffset + this.position);
          if (opaque !== undefined) { text(opaque, true); this.position++; }
          else if (!literal && (inner === "$" || inner === "`")) {
            this.expansion(parts, true);
            const part = parts.at(-1)!;
            const selector = getArraySelector(part);
            nameListing ||= part.kind === "variable" && (part.prefixNames === "@" || !!part.transform && (part.name === "@" || selector?.kind === "members" && selector.separator === "@"));
          }
          else if (inner === "\\" && /[$`"\\\n]/u.test(this.source[this.position + 1] ?? "")) {
            const escaped = this.source[this.position + 1]!;
            if (escaped !== "\n") text(escaped, true, false, this.position, this.position + 2);
            else this.printedNewlineReduction++;
            this.position += 2;
          } else if (!this.braceReplay) {
            const runStart = this.position;
            const plainEnd = this.plainEnd(runStart);
            this.position++;
            while (this.position < plainEnd) {
              const cc = this.source.charCodeAt(this.position);
              if (cc === 34 || cc === 36 || cc === 96 || cc === 92) break;
              this.position++;
            }
            text(this.source.slice(runStart, this.position), true, false, runStart, this.position);
          } else {
            text(inner, true);
            this.position++;
          }
        }
        if (this.source[this.position] !== '"' && !this.braceReplay && !this.completionWordList) this.error("Unterminated double quote", { quote: '"', line: quoteLine });
        if (parts.length === quoteParts) setQuoteMarker(parts.at(-1)!, false);
        if (nameListing) {
          this.budget.admit();
          const group = {};
          for (let index = quoteParts - 1; index < parts.length; index++) {
            this.budget.admit();
            const part = parts[index]!;
            // A preceding explicit empty quote can share this text part;
            // its independent field-presence contribution must survive.
            if (index !== quoteParts - 1 || isQuoteMarker(part) || part.kind !== "text" || part.value !== "") prefixNameQuoteGroups.set(part, group);
          }
        }
        const spelling = expansionSpellings.get(parts.at(-1)!);
        if (spelling) spelling.end = Math.min(this.position + 1, this.source.length);
        if (this.position < this.source.length) this.position++;
      } else if (current === "\\" && (
        (!arithmeticExpansion && (!enclosingQuoted || arithmetic))
        || ["$", "`", '"', "\\", "\n"].includes(this.source[this.position + 1] ?? "")
        || (enclosingQuoted && terminator === "}" && this.source[this.position + 1] === "}")
      )) {
        if (this.source[this.position + 1] !== "\n") plain = false;
        this.position++;
        if (this.position === this.source.length) {
          if (!this.braceReplay && !this.completionWordList) this.error("Trailing escape");
          text("", true);
          break;
        }
        if (this.source[this.position] !== "\n") text(this.sourceValues?.get(this.sourceOffset + this.position) ?? this.source[this.position]!, true, false, this.position - 1, this.position + 1);
        else this.printedNewlineReduction++;
        this.position++;
      } else if (current === "$" || current === "`") {
        plain = false;
        if (literal) {
          text(this.literalExpansion(), current === "`");
        }
        else this.expansion(parts, enclosingQuoted);
      } else {
        if (arithmetic) {
          if (current === "(") parentheses++;
          else if (current === ")") parentheses--;
          else if (current === "?") conditionals++;
          else if (current === ":" && conditionals > 0) conditionals--;
          text(current, false);
          this.position++;
        } else if (!regexBracket && (!terminator || terminator === "}") && !this.braceReplay && (conditionalPattern || patternParentheses === 0) && this.position > assignmentSubscriptEnd) {
          const runStart = this.position;
          const plainEnd = this.plainEnd(runStart);
          this.position++;
          while (this.position < plainEnd) {
            const c = this.source.charCodeAt(this.position);
            // Shell separators are literal inside a brace-terminated operand.
            // Conditional groups and regex brackets keep their boundary handling above.
            if (c === 60 || c === 62 || c === 36 || c === 96 || c === 34 || c === 39 || c === 92 || c > 127
              || (conditionalPattern === "regex" && c === 91)
              || (terminator ? c === 125 : c <= 32 || c === 59 || c === 124 || c === 38 || c === 40 || c === 41)) break;
            this.position++;
          }
          text(this.source.slice(runStart, this.position), false, false, runStart, this.position);
        } else {
          text(current, false);
          this.position++;
        }
      }
    }
    if (alternateSingleQuoted) this.error("Unterminated single quote", { quote: "'", line: this.lineAt(offset) });
    if (conditionalPattern === "regex" && patternParentheses > 0) this.error("Unterminated conditional regular expression group");
    const raw = this.source.slice(offset, this.position);
    let rawNewlines = 0;
    let nlPos = raw.indexOf("\n");
    while (nlPos !== -1) {
      rawNewlines++;
      nlPos = raw.indexOf("\n", nlPos + 1);
    }
    const printedNewlines = rawNewlines - (this.printedNewlineReduction - reduction);
    const plainStr = plain
      ? (parts.length === 1 && parts[0]!.kind === "text" ? parts[0]!.value : parts.length === 0 ? "" : parts.map((part) => part.kind === "text" ? part.value : "").join(""))
      : undefined;
    return unprinted === this.unprintedWords ? (plainStr !== undefined ? { parts, offset, printedNewlines, plain: plainStr } : { parts, offset, printedNewlines }) : (plainStr !== undefined ? { parts, offset, plain: plainStr } : { parts, offset });
  }

  hasClosingExtglobParen(openIndex: number): boolean {
    let depth = 0;
    for (let i = openIndex; i < this.source.length; i++) {
      const ch = this.source[i]!;
      if (ch === "\n") return false;
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === "'") {
        const end = this.source.indexOf("'", i + 1);
        if (end < 0) return false;
        i = end;
        continue;
      }
      if (ch === '"') {
        i++;
        while (i < this.source.length && this.source[i] !== '"') {
          if (this.source[i] === "\\") i++;
          i++;
        }
        continue;
      }
      if (ch === "(") {
        if (++depth > this.budget.maxSyntaxDepth) return false;
      } else if (ch === ")") {
        if (--depth === 0) return true;
      }
    }
    return false;
  }

  ansiWord(): ShellValue {
    const quoteLine = this.lineAt(this.position);
    this.position += 2;
    const bytes: number[] = [];
    const encoder = new TextEncoder();
    const escapes: Readonly<Record<string, number>> = { a: 7, b: 8, e: 27, E: 27, f: 12, n: 10, r: 13, t: 9, v: 11, "\\": 92, "'": 39, '"': 34, "?": 63 };
    while (this.position < this.source.length) {
      const opaque = this.sourceValues?.get(this.sourceOffset + this.position);
      if (opaque !== undefined) {
        this.budget.admit();
        bytes.push(...shellValueBytes(opaque));
        this.position++;
        continue;
      }
      const character = this.source[this.position]!;
      if (character !== "'" && character !== "\\") {
        const start = this.position;
        // Bound temporary bytes and spread arguments without splitting a surrogate pair.
        do {
          this.position += this.source.codePointAt(this.position)! > 0xffff ? 2 : 1;
        } while (this.position < this.source.length && this.position - start < 4096
          && this.source[this.position] !== "'" && this.source[this.position] !== "\\"
          && !this.sourceValues?.has(this.sourceOffset + this.position));
        const literal = this.source.slice(start, this.position);
        bytes.push(...(this.byteSource ? latin1Bytes(literal) : encoder.encode(literal)));
        continue;
      }
      this.position++;
      if (character === "'") {
        const nul = bytes.indexOf(0);
        const raw = Uint8Array.from(nul < 0 ? bytes : bytes.slice(0, nul));
        if (this.byteSource) { this.budget.admit(2); return shellValueFromBytes(raw); }
        const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
        try { return decoder.decode(raw); }
        catch (error) {
          this.budget.admit(0);
          if (!(error instanceof TypeError) || ("code" in error && error.code !== "ERR_ENCODING_INVALID_ENCODED_DATA")) throw error;
          this.budget.admit(2);
          return shellValueFromBytes(raw);
        }
      }
      const escape = this.source[this.position++];
      if (escape === undefined) this.error("Unterminated ANSI-C quote", { quote: "'", line: quoteLine });
      if (escapes[escape] !== undefined) { bytes.push(escapes[escape]!); continue; }
      if (/[0-7]/u.test(escape)) {
        const digits = escape + (/^[0-7]{0,2}/u.exec(this.source.slice(this.position))?.[0] ?? "");
        this.position += digits.length - 1;
        bytes.push(parseInt(digits, 8) & 255);
      } else if (["x", "u", "U"].includes(escape)) {
        const maximum = escape === "x" ? 2 : escape === "u" ? 4 : 8;
        const start = this.position;
        let code = 0;
        while (this.position - start < maximum) {
          const digit = this.source.charCodeAt(this.position);
          const value = digit >= 48 && digit <= 57 ? digit - 48
            : digit >= 65 && digit <= 70 ? digit - 55
            : digit >= 97 && digit <= 102 ? digit - 87 : -1;
          if (value < 0) break;
          code = code * 16 + value;
          this.position++;
        }
        if (this.position === start) { bytes.push(92, escape.charCodeAt(0)); continue; }
        if (escape === "x") bytes.push(code);
        else if (this.byteLocale && code > 127) {
          bytes.push(...encoder.encode(`\\${code <= 0xffff ? "u" : "U"}${code.toString(16).toUpperCase().padStart(code <= 0xffff ? 4 : 8, "0")}`));
        } else {
          if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) this.error("Unsupported non-scalar ANSI-C Unicode escape");
          bytes.push(...encoder.encode(String.fromCodePoint(code)));
        }
      } else if (escape === "c" && this.source[this.position] !== "'" && this.position < this.source.length) {
        const control = this.source[this.position++]!;
        if (control === "\\" && this.source[this.position] === "\\") this.position++;
        bytes.push(control === "?" ? 127 : control.toUpperCase().charCodeAt(0) & 31);
      } else bytes.push(92, ...encoder.encode(escape));
    }
    this.error("Unterminated ANSI-C quote", { quote: "'", line: quoteLine });
  }

  private readExpansionName(): string | undefined {
    while (this.source.startsWith("\\\n", this.position)) this.position += 2;
    const first = this.source[this.position];
    if (first && "?@*#-$".includes(first)) {
      this.position++;
      return first;
    }
    if (first && /^[0-9]$/u.test(first)) {
      let name = "";
      while (this.position < this.source.length) {
        if (this.source.startsWith("\\\n", this.position)) { this.position += 2; continue; }
        const ch = this.source[this.position];
        if (!ch || !/^[0-9]$/u.test(ch)) break;
        name += ch;
        this.position++;
      }
      return name;
    }
    if (first && /^[a-zA-Z_]$/u.test(first)) {
      let name = "";
      while (this.position < this.source.length) {
        if (this.source.startsWith("\\\n", this.position)) { this.position += 2; continue; }
        const ch = this.source[this.position];
        if (!ch || !/^[a-zA-Z_0-9]$/u.test(ch)) break;
        name += ch;
        this.position++;
      }
      return name;
    }
    return undefined;
  }

  peekAfterContinuation(offset = this.position): number {
    while (this.source.startsWith("\\\n", offset)) offset += 2;
    return offset;
  }

  retainSubstitutionSource(script: Script, source: string, lineOffset: number, sourceOffset: number, values = this.sourceValues, ordinaryBacktick = false): void {
    this.budget.admit();
    let sourceValues: Map<number, ByteShellValue> | undefined;
    if (values?.size) {
      sourceValues = new Map();
      for (const [offset, value] of values) {
        if (offset >= sourceOffset && offset < sourceOffset + source.length) {
          this.budget.admit();
          sourceValues.set(offset - sourceOffset, value);
        }
      }
    }
    substitutionSources.set(script, {
      source, depth: this.depth + this.operandDepth + 1, lineOffset,
      byteLocale: this.byteLocale, ordinaryBacktick, sourceValues,
      byteSource: this.byteSource, syntax: this.syntax, extglob: this.extglob,
      hadAliases: !!this.aliases?.size,
    });
  }

  expansion(parts: WordPart[], quoted: boolean): void {
    this.budget.admit();
    const spellingStart = this.position;
    const line = this.documentLine ?? this.lineAt(this.position);
    if (this.source[this.position] === "`") {
      if (this.braceReplay && this.position === this.source.length - 1) {
        parts.push({ kind: "text", value: "`", quoted });
        this.position++;
        return;
      }
      this.position++;
      let source = "";
      const sourceValues = this.sourceValues ? new Map<number, ByteShellValue>() : undefined;
      const backtickEscapable = quoted && this.documentLine === undefined ? /[$`\\"]/u : /[$`\\]/u;
      while (this.position < this.source.length && this.source[this.position] !== "`") {
        if (this.source.startsWith("\\\n", this.position)) { this.position += 2; continue; }
        if (this.source[this.position] === "\\" && backtickEscapable.test(this.source[this.position + 1] ?? "")) this.position++;
        const opaque = this.sourceValues?.get(this.sourceOffset + this.position);
        if (opaque !== undefined) { this.budget.admit(); sourceValues!.set(source.length, opaque); }
        source += this.source[this.position++]!;
      }
      if (this.source[this.position] !== "`") this.error("Unterminated command substitution");
      this.position++;
      try {
        const script = parseSource(source, this.depth + this.operandDepth + 1, this.warnings, line - 1, this.byteLocale, this.budget, this.documentLine === undefined, sourceValues, this.byteSource, this.syntax, this.aliases, this.extglob);
        this.retainSubstitutionSource(script, source, line - 1, 0, sourceValues, this.documentLine === undefined);
        parts.push({ kind: "substitution", form: "backtick", script, line, quoted });
      }
      catch (error) {
        if (this.documentLine === undefined || !(error instanceof ShellSyntaxError) || /nesting|exceeds/u.test(error.reason)) throw error;
        this.budget.admit();
        parts.push({ kind: "failed-substitution", diagnostic: this.documentSubstitutionError(source, error, true).diagnostic, quoted });
      }
      if (this.documentLine === undefined) {
        this.budget.admit();
        expansionSpellings.set(parts.at(-1)!, { source: this.source, start: spellingStart, end: this.position });
      }
      return;
    }
    this.position++;
    const c1 = this.source.charCodeAt(this.position);
    if ((c1 >= 65 && c1 <= 90) || (c1 >= 97 && c1 <= 122) || c1 === 95) {
      let end = this.position + 1;
      while (end < this.source.length) {
        const cc = this.source.charCodeAt(end);
        if ((cc >= 65 && cc <= 90) || (cc >= 97 && cc <= 122) || (cc >= 48 && cc <= 57) || cc === 95) end++;
        else break;
      }
      if (this.source.charCodeAt(end) !== 92) {
        const name = this.source.slice(this.position, end);
        this.position = end;
        const part: WordPart = { kind: "variable", name, quoted, line };
        parts.push(part);
        if (this.documentLine === undefined) {
          this.budget.admit();
          if (this.hasBrace) expansionSpellings.set(part, { source: this.source, start: spellingStart, end });
        }
        return;
      }
    }
    if (this.source[this.position] === "!" && !this.syntax.specialParameters.length
      || (!quoted && ["'", '"'].includes(this.source[this.position] ?? ""))) this.error("Unsupported shell quoting or special parameter");
    while (this.source.startsWith("\\\n", this.position)) this.position += 2;
    const firstParen = this.source[this.position] === "(" ? this.position : -1;
    const secondParen = firstParen !== -1 ? this.peekAfterContinuation(firstParen + 1) : -1;
    const arithmeticEndPos = secondParen !== -1 && this.source[secondParen] === "("
      ? arithmeticEnd(this.source, secondParen + 1, true, this.budget.maxSyntaxDepth) : -1;
    if (arithmeticEndPos !== -1) {
      const start = secondParen + 1;
      const end = arithmeticEndPos;
      const source = this.source.slice(start, end);
      parts.push({ kind: "arithmetic", expression: prepareArithmetic(source, this.budget), source, line, quoted });
      const afterFirstClose = this.peekAfterContinuation(end + 1);
      this.position = afterFirstClose + 1;
    } else if (this.source[this.position] === "[") {
      const start = ++this.position;
      if (this.depth + this.operandDepth + 1 > this.budget.maxSyntaxDepth) this.error(`Syntax nesting exceeds ${this.budget.maxSyntaxDepth}`);
      this.operandDepth++;
      try { this.word("]", true, false, false, true); }
      finally { this.operandDepth--; }
      if (this.source[this.position] !== "]") this.error("Unterminated arithmetic expression");
      const source = this.source.slice(start, this.position++);
      parts.push({ kind: "arithmetic", expression: prepareArithmetic(source, this.budget), source, line, quoted });
    } else if (this.source[this.position] === "(") {
      const start = this.position + 1;
      let nested: Parser;
      let script: Script;
      try {
        this.budget.admit();
        nested = new Parser(this.budget, this.source.slice(start), this.depth + this.operandDepth + 1, this.warnings, this.lineAt(start) - 1, undefined, this.byteLocale, false, this.lineIndex, this.sourceOffset + start, false, this.sourceValues, this.byteSource, this.syntax, this.aliases, this.extglob);
        script = nested.script(new Set([")"]));
      }
      catch (error) {
        if (this.documentLine !== undefined && error instanceof ShellSyntaxError && !/nesting|exceeds/u.test(error.reason)) throw this.documentSubstitutionError(this.source.slice(start), error);
        if (error instanceof ShellSyntaxError && !/Unterminated|nesting|exceeds/u.test(error.reason)) throw new ShellSyntaxError(error.reason, start + error.offset, secondParen !== -1 && this.source[secondParen] === "(" ? error.exitCode : 127);
        throw error;
      }
      if (nested.current.value !== ")") {
        if (this.documentLine !== undefined) throw this.documentSubstitutionError(this.source.slice(start), new ShellSyntaxError("Unterminated command substitution", nested.current.offset));
        this.error("Unterminated command substitution");
      }
      if (nested.lexer.documents.length) this.error("Here-document requires a newline before closing command substitution");
      this.position += nested.current.end + 1;
      if (script.printedNewlines === undefined) this.unprintedWords++;
      else this.printedNewlineReduction += this.lineAt(this.position - 1) - this.lineAt(start) - script.printedNewlines;
      this.retainSubstitutionSource(script, this.source.slice(start, this.position - 1), this.lineAt(start) - 1, this.sourceOffset + start);
      parts.push({ kind: "substitution", form: "dollar-parenthesis", script, line, sourceLine: script.line ?? line, quoted });
    } else if (this.source[this.position] === "{") {
      this.position = this.peekAfterContinuation(this.position + 1);
      if (this.source[this.position] === "(") {
        const closeParen = this.source.indexOf(")", this.position + 1);
        if (closeParen > this.position) {
          const zshFlags = this.source.slice(this.position + 1, closeParen);
          this.position = this.peekAfterContinuation(closeParen + 1);
          if (this.source[this.position] === "\"" || this.source[this.position] === "\x27" || this.source[this.position] === "$") {
            const innerWord = this.word("}");
            if (this.source[this.position] !== "}") this.error("Unterminated parameter expansion");
            this.position++;
            for (const pt of innerWord.parts) {
              parts.push(zshFlags.includes("f") && pt.kind === "substitution" ? { ...pt, quoted: false } : pt);
            }
            return;
          }
          const zName = this.readExpansionName();
          if (zName && this.source[this.position] === "}") {
            this.position++;
            parts.push({
              kind: "variable",
              name: zName,
              quoted,
              indirect: zshFlags.includes("P"),
              ...(zshFlags.includes("t") ? { transform: "a" as const, zshType: true } : {}),
            } as Extract<WordPart, { kind: "variable" }>);
            return;
          }
        }
      }
      const parameterStart = this.position - 2;
      const afterBang = this.peekAfterContinuation(this.position + 1);
      const listing = this.source[this.position] === "!" && (this.source[afterBang] === "#" || /[a-zA-Z_0-9]/u.test(this.source[afterBang] ?? ""));
      if (listing) this.position = afterBang;
      const afterHash = this.peekAfterContinuation(this.position + 1);
      const length = !listing && this.source[this.position] === "#" && (/[a-zA-Z_0-9]/u.test(this.source[afterHash] ?? "")
        || ["@", "*", "#", "?", "$", "-"].includes(this.source[afterHash] ?? "") && this.source[this.peekAfterContinuation(afterHash + 1)] === "}"
        || this.syntax.specialParameters.some(parameter => parameter.name === this.source[afterHash]));
      if (length) this.position = afterHash;
      const specialParameter = this.syntax.specialParameters.find(parameter => parameter.name === this.source[this.position]);
      if (specialParameter) this.position += specialParameter.name.length;
      const name = specialParameter?.name ?? this.readExpansionName();
      if (!name) this.error("Unsupported parameter expansion");
      this.position = this.peekAfterContinuation(this.position);
      let prefixNames: "*" | "@" | undefined;
      let indirect = false;
      if (listing && this.source[this.position] !== "[") {
        const separator = this.source[this.position];
        const afterSep = this.peekAfterContinuation(this.position + 1);
        if ((separator === "*" || separator === "@") && this.source[afterSep] === "}") {
          prefixNames = separator;
          this.position = afterSep;
        } else indirect = true;
      }
      let selector: ArraySelector | undefined;
      if (this.source[this.position] === "[") {
        if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/u.test(name)) this.error("Unsupported indexed-array parameter");
        const start = ++this.position;
        const keyWord = this.word("]");
        const end = this.position;
        if (this.source[end] !== "]") this.error("Unterminated indexed-array subscript");
        selector = arraySelector(this.source.slice(start, end), start, this.budget, keyWord);
        this.position = this.peekAfterContinuation(end + 1);
        if (listing && selector.kind === "members" && this.source[this.position] !== "}" && this.source[this.position] !== "@") this.error("Unsupported array-key operator");
      }
      if (listing && selector?.kind === "element") indirect = true;
      if (listing && selector?.kind === "members" && this.syntax.arrayKeys) {
        this.budget.admit();
        selector = { kind: "keys", separator: selector.separator };
      }
      let transform: Extract<WordPart, { kind: "variable" }>["transform"];
      if (this.source[this.position] === "@") {
        const opPos = this.peekAfterContinuation(this.position + 1);
        const operation = this.source[opPos] as typeof transform;
        const closePos = this.peekAfterContinuation(opPos + 1);
        if (length || prefixNames || !["Q", "E", "a", "A", "K", "k", "P", "u", "U", "L"].includes(operation ?? "") || this.source[closePos] !== "}") this.error("Unsupported parameter transform");
        transform = operation;
        this.position = closePos;
      }
      const firstOpChar = this.source[this.position];
      const secondOpPos = this.peekAfterContinuation(this.position + 1);
      const secondOpChar = this.source[secondOpPos];
      const caseOperator = firstOpChar === "^" || firstOpChar === "," ? firstOpChar.repeat(secondOpChar === firstOpChar ? 2 : 1) : undefined;
      let operator = caseOperator;
      let operatorEnd = caseOperator ? (caseOperator.length === 2 ? secondOpPos + 1 : this.position + 1) : this.position;
      if (!operator) {
        if (firstOpChar === ":" && secondOpChar && "-=+?".includes(secondOpChar)) {
          operator = `:${secondOpChar}`;
          operatorEnd = secondOpPos + 1;
        } else if ((firstOpChar === "#" || firstOpChar === "%") && secondOpChar === firstOpChar) {
          operator = `${firstOpChar}${secondOpChar}`;
          operatorEnd = secondOpPos + 1;
        } else if (firstOpChar === "/" && secondOpChar && "/#%".includes(secondOpChar)) {
          operator = `/${secondOpChar}`;
          operatorEnd = secondOpPos + 1;
        } else if (firstOpChar && "-=+?#%/".includes(firstOpChar)) {
          operator = firstOpChar;
          operatorEnd = this.position + 1;
        }
      }
      let alternate: Word | undefined;
      let replacement: Word | undefined;
      let substring: Extract<WordPart, { kind: "variable" }>["substring"];
      if (operator || this.source[this.position] === ":") {
        if (this.depth + this.operandDepth + 1 > this.budget.maxSyntaxDepth) this.error(`Syntax nesting exceeds ${this.budget.maxSyntaxDepth}`);
        this.operandDepth++;
        try {
          if (operator) {
            if (length) this.error("Invalid length expansion");
            this.position = operatorEnd;
            // Bash consumes the first slash after // as pattern text, not a separator.
            const leadingSlash = operator === "//" && this.source[this.position] === "/";
            if (leadingSlash) this.position++;
            alternate = this.word(operator.startsWith("/") ? "/}" : "}", quoted && !caseOperator && !["#", "##", "%", "%%"].includes(operator) && !operator.startsWith("/"));
            if (leadingSlash) {
              this.budget.admit();
              alternate = { ...alternate, offset: operatorEnd, ...(alternate.plain !== undefined ? { plain: `/${alternate.plain}` } : {}) };
              alternate.parts.unshift({ kind: "text", value: "/", quoted: false });
            }
            if (operator.startsWith("/") && this.source[this.position] === "/") {
              this.position++;
              replacement = this.word("}");
            }
          } else {
            if (length || (name !== "@" && name !== "*" && !/^(?:[a-zA-Z_][a-zA-Z_0-9]*|[0-9]+)$/u.test(name))) this.error("Unsupported non-scalar substring expansion");
            this.position = secondOpPos;
            const offset = this.word(":}", true, false, true);
            let substringLength: Word | undefined;
            if (this.source[this.position] === ":") {
              this.position++;
              substringLength = this.word("}", true, false, true);
            }
            this.budget.admit();
            substring = { offset, ...(substringLength ? { length: substringLength } : {}), source: this.source.slice(parameterStart, this.position + 1) };
          }
        } finally { this.operandDepth--; }
      }
      this.position = this.peekAfterContinuation(this.position);
      if (this.source[this.position] !== "}") {
        let end = this.position;
        if (this.ordinaryBacktick && !selector && !operator && !substring && /^[a-zA-Z_]/u.test(name)
          && !"^,@".includes(this.source[this.position] ?? "")) {
          while (end < this.source.length && !" \t\r\n$`'\"\\{}[]();|&<>".includes(this.source[end]!)) end++;
        }
        if (end === this.position || this.source[end] !== "}") this.error("Unterminated or unsupported parameter expansion");
        this.position = end + 1;
        parts.push({ kind: "failed-parameter", source: this.source.slice(parameterStart, this.position), line, quoted });
      } else {
        this.position++;
        const part: Extract<WordPart, { kind: "variable" }> = { kind: "variable", name, quoted, line, ...(indirect ? { indirect: true } : {}), ...(specialParameter ? { specialParameter } : {}), ...(prefixNames ? { prefixNames } : {}), ...(transform ? { transform } : {}), ...(length ? { length } : {}), ...(operator ? { operator, alternate: alternate! } : {}), ...(replacement ? { replacement } : {}), ...(substring ? { substring } : {}) };
        if (listing && selector) part.keys = true;
        if (selector) setArraySelector(part, selector);
        parts.push(part);
      }
    } else {
      const specialParameter = this.syntax.specialParameters.find(parameter => parameter.name === this.source[this.position]);
      if (specialParameter) this.position += specialParameter.name.length;
      const name = specialParameter?.name ?? (this.source[this.position] && /^[0-9]$/u.test(this.source[this.position]!) ? this.source[this.position++] : this.readExpansionName());
      if (name) {
        parts.push({ kind: "variable", name, quoted, line, ...(name.length === 1 && name >= "0" && name <= "9" ? { nounsetName: `$${name}` } : {}), ...(specialParameter ? { specialParameter } : {}) });
      } else parts.push({ kind: "text", value: "$", quoted });
    }
    if (this.documentLine === undefined) {
      this.budget.admit();
      if (this.hasBrace) expansionSpellings.set(parts.at(-1)!, { source: this.source, start: spellingStart, end: this.position });
    }
  }
}

const EMPTY_STOPS_SET: ReadonlySet<string> = new Set();
const UNEXPECTED_SIMPLE_KEYWORDS: ReadonlySet<string> = new Set(["!", "then", "else", "elif", "fi", "do", "done", "}", "case", "esac", "select", "function", "[[", "]]"]);
const REDIRECT_OPS_SET: ReadonlySet<string> = new Set([">", ">>", "<", "<>", "<<", "<<-", "<<<", ">&", "<&", ">|", "&>", "&>>"]);
const REDIRECT_FD_NEXT_SET: ReadonlySet<string> = new Set([">", ">>", "<", "<>", "<<", "<<-", "<<<", ">&", "<&", ">|"]);
function isIndexedDeclarationWords(words: readonly Word[]): boolean {
  let index = 0;
  while (words[index] && scalarAssignmentName(words[index]!)) index++;
  const p = words[index]?.plain;
  return p === "declare" || p === "typeset" || p === "local" || p === "readonly" || p === "export";
}

interface AliasFrame {
  readonly lexer: Lexer;
  readonly next: Token | undefined;
  readonly name: string;
  readonly trailing: boolean;
  readonly parent: AliasFrame | undefined;
}

class Parser {
  lexer: Lexer;
  private aliasFrames: AliasFrame[] | undefined;
  private activeAliases: Set<string> | undefined;
  private aliasNextWords: WeakSet<Token> | undefined;
  private tokenAliases: WeakMap<Token, AliasFrame | undefined> | undefined;
  private tokenLexers: WeakMap<Token, Lexer> | undefined;
  current: Token;
  lookahead: Token | undefined;
  nesting = 0;
  hasFunction = false;
  readonly openCommands: { name: string; line: number }[] = [];
  completedInput?: { lists: AndOr[]; count: number; line: number };

  constructor(readonly budget: ParseBudget, source: string, depth: number, warnings: string[] = [], lineOffset = 0, position?: number, byteLocale = false, partial = false, lineIndex: SourceLineIndex | undefined = source.includes("\n") ? new SourceLineIndex(source, budget) : undefined, sourceOffset = 0, ordinaryBacktick = false, sourceValues?: ReadonlyMap<number, ByteShellValue>, byteSource = false, syntax: CapturedShellSyntax = defaultSyntax, private readonly aliases?: ReadonlyMap<string, string>, readonly extglob = false, private readonly inputProgress?: ShellInputProgress) {
    if (position === undefined && depth === 0 && source.includes("\0")) throw new ShellSyntaxError("NUL bytes are not valid shell source", source.indexOf("\0"));
    budget.admit();
    this.lexer = new Lexer(budget, source, depth, warnings, lineOffset, byteLocale, undefined, partial, lineIndex, sourceOffset, ordinaryBacktick, sourceValues, byteSource, syntax, aliases, extglob);
    this.lexer.position = position ?? 0;
    this.current = this.lexer.next();
  }

  error(message: string, compoundList = false): never {
    const command = this.current.kind === "end" ? this.openCommands.findLast((command) => ["{", "if", "while", "until", "for", "case"].includes(command.name)) : undefined;
    if (compoundList && command && this.lexer.ordinaryBacktick) throw new CompoundListEofError(message, this.current.offset, 2, command);
    throw new ShellSyntaxError(message, this.current.offset, 2, command);
  }

  advance(): Token {
    const previous = this.current;
    this.current = this.lookahead ?? this.nextToken();
    if (this.tokenLexers) this.lexer = this.tokenLexers.get(this.current) ?? this.lexer;
    this.lookahead = undefined;
    return previous;
  }

  peek(): Token {
    if (!this.lookahead) {
      const lexer = this.lexer;
      this.lookahead = this.nextToken();
      this.lexer = lexer;
    }
    return this.lookahead;
  }

  private nextToken(): Token {
    let token = this.lexer.next();
    // Until the first expansion every token belongs to the original lexer.
    if (!this.aliasFrames) return token;
    (this.tokenLexers ??= new WeakMap()).set(token, this.lexer);
    (this.tokenAliases ??= new WeakMap()).set(token, this.aliasFrames?.at(-1));
    let trailing = false;
    while (token.kind === "end" && this.aliasFrames?.length) {
      const inComment = this.lexer.inComment;
      const frame = this.aliasFrames.pop()!;
      this.activeAliases!.delete(frame.name);
      this.lexer = frame.lexer;
      trailing ||= frame.trailing;
      if (inComment) {
        // An alias buffer boundary does not end a comment on the invocation line.
        this.lexer.position = frame.next?.offset ?? this.lexer.position;
        this.lexer.inComment = true;
      }
      if (frame.next && !inComment) token = frame.next;
      else {
        token = this.lexer.next();
        this.tokenLexers.set(token, this.lexer);
        this.tokenAliases.set(token, this.aliasFrames.at(-1));
      }
    }
    if (trailing) (this.aliasNextWords ??= new WeakSet()).add(token);
    return token;
  }

  private expandAlias(): void {
    if (!this.aliases?.size) return;
    while (this.current.kind === "word") {
      const name = this.current.word?.plain;
      if (name === undefined || this.current.word!.parts.some(part => part.quoted)) return;
      const value = this.aliases.get(name);
      if (value === undefined) return;
      // Lookahead can pop frames before this token is expanded. Keep its ancestry
      // linked independently of the active stack, without copying it per token.
      const ancestry = this.tokenAliases?.get(this.current);
      if (ancestry === this.aliasFrames?.at(-1)) {
        if (this.activeAliases?.has(name)) return;
      } else for (let frame = ancestry; frame; frame = frame.parent) {
        if (frame.name === name) return;
      }
      this.budget.admit(value.length + 1);
      const lexer = this.lexer;
      const line = lexer.lineAt(this.current.offset);
      const next = this.lookahead;
      // Lookahead read before the first expansion has no recorded lexer yet.
      if (next && !this.aliasFrames) (this.tokenLexers ??= new WeakMap()).set(next, lexer);
      this.lookahead = undefined;
      (this.aliasFrames ??= []).push({ lexer, next, name, trailing: value.endsWith(" ") || value.endsWith("\t"), parent: this.aliasFrames?.at(-1) });
      (this.activeAliases ??= new Set()).add(name);
      this.lexer = new Lexer(this.budget, value, lexer.depth, lexer.warnings, line - 1, lexer.byteLocale, undefined, false, undefined, 0, false, undefined, lexer.byteSource, lexer.syntax, this.aliases, lexer.extglob);
      this.current = this.nextToken();
    }
  }

  private assignmentWord(compound = false): Word {
    const word = this.current.word!;
    const bracket = word.spelling !== undefined && word.spelling.includes("[") ? word.spelling.indexOf("[") : -1;
    const prefix = bracket >= 0 ? word.spelling!.slice(0, bracket) : undefined;
    if (bracket >= 0 && (compound && bracket === 0 || prefix && scalarAssignmentName({ offset: word.offset,
      parts: [{ kind: "text", quoted: false, value: prefix + "=" }] }) === prefix)) {
      const scanner = new Lexer(this.budget, this.lexer.source, this.lexer.depth, [], this.lexer.lineOffset, this.lexer.byteLocale, undefined, false, this.lexer.lineIndex, this.lexer.sourceOffset, this.lexer.ordinaryBacktick, this.lexer.sourceValues, this.lexer.byteSource, this.lexer.syntax, this.aliases, this.lexer.extglob);
      scanner.position = word.offset + bracket + 1;
      scanner.word("]");
      const end = scanner.position;
      if (end >= this.current.end && this.lexer.source[end] === "]"
        && (this.lexer.source[end + 1] === "=" || this.lexer.source.slice(end + 1, end + 3) === "+=")) {
        // Only assignment positions may keep whitespace inside a subscript.
        // Ordinary argv words such as `echo a[x y]=z` retain their boundaries.
        this.lexer.position = word.offset;
        const parsed = this.lexer.word(undefined, false, false, false, false, end);
        this.budget.admit();
        const complete = { ...parsed, spelling: this.lexer.source.slice(word.offset, this.lexer.position) };
        this.lookahead = undefined;
        this.current = this.lexer.next();
        return complete;
      }
    }
    return this.advance().word!;
  }

  is(value: string): boolean { return this.current.value === value; }

  isEnd(): boolean { return this.current.kind === "end"; }

  expect(value: string, compoundList = false): void {
    if (!this.is(value)) this.error(`Expected ${value}`, compoundList);
    this.advance();
  }

  newlines(): void { while (this.is("\n")) this.advance(); }

  script(stops: ReadonlySet<string> = EMPTY_STOPS_SET, inputUnit = false, captureInputUnits = false): Script {
    this.budget.admit();
    const start = this.current.offset;
    const lexer = this.lexer;
    const warningStart = lexer.warnings.length;
    const progress = !this.aliasFrames?.length ? this.inputProgress : undefined;
    const saved = progress?.get(start);
    const lists: AndOr[] = saved?.lists ?? [];
    const separators: boolean[] = saved?.separators ?? [];
    if (saved) {
      lists.length = saved.count;
      this.current = saved.current;
      lexer.position = saved.position;
      this.hasFunction ||= saved.hasFunction;
      lexer.printedNewlineReduction = saved.printedNewlineReduction;
      lexer.unprintedWords = saved.unprintedWords;
      lexer.warnings.push(...saved.warnings);
      if (saved.script) return saved.script;
      separators.length = saved.count;
    }
    if (inputUnit && this.is("\n")) return { lists, line: lexer.lineAt(this.current.offset) };
    let line = saved?.line ?? lexer.lineAt(this.current.offset);
    const checkpoint = (script?: Script): void => {
      if (!progress || this.lexer !== lexer || this.aliasFrames?.length || this.lookahead || lexer.documents.length) return;
      this.budget.admit();
      progress.set(start, {
        lists, separators, count: lists.length, line, current: this.current,
        position: lexer.position, hasFunction: this.hasFunction,
        printedNewlineReduction: lexer.printedNewlineReduction, unprintedWords: lexer.unprintedWords,
        warnings: lexer.warnings.slice(warningStart), ...(script ? { script } : {}),
      });
    };
    const newlines = (): void => {
      while (this.is("\n")) { checkpoint(); this.advance(); }
    };
    newlines();
    if (!lists.length) line = lexer.lineAt(this.current.offset);
    if (captureInputUnits) this.completedInput = { lists, count: 0, line };
    while (this.current.kind !== "end" && !stops.has(this.current.value)) {
      this.expandAlias();
      if (this.is("\n")) {
        if (captureInputUnits) this.completedInput!.count = lists.length;
        if (inputUnit && !this.aliasFrames?.length) break;
        newlines();
        continue;
      }
      if (this.isEnd() || stops.has(this.current.value)) break;
      this.budget.admit();
      const pipelines = [this.pipeline()];
      const operators: ("&&" | "||")[] = [];
      while (this.is("&&") || this.is("||")) {
        operators.push(this.advance().value as "&&" | "||");
        this.newlines();
        pipelines.push(this.pipeline());
      }
      const terminator = this.is("&") ? Object.freeze({ operator: "&" as const, offset: this.current.offset, line: this.lexer.lineAt(this.current.offset) }) : undefined;
      lists.push(terminator ? { pipelines, operators, terminator } : { pipelines, operators });
      separators.push(this.is("\n"));
      if (captureInputUnits && this.is("\n")) this.completedInput!.count = lists.length;
      if (inputUnit && !this.aliasFrames?.length && this.is("\n")) break;
      if (terminator || this.is(";") || this.is("\n")) {
        if (this.is("\n")) checkpoint();
        this.advance();
        if (captureInputUnits && this.is("\n")) this.completedInput!.count = lists.length;
        if (inputUnit && !this.aliasFrames?.length && this.is("\n")) break;
        newlines();
      } else if (!this.isEnd() && !this.is(")") && !(stops.has(this.current.value) && ([";;", ";&", ";;&"].includes(this.current.value) || isSelfDelimitingCompound(pipelines.at(-1)?.commands.at(-1))))) this.error("Expected command separator");
    }
    if (this.lexer.depth === 0) {
      this.budget.admit();
      if (this.hasFunction) scriptSeparators.set(lists, Object.freeze(separators));
      const script = { lists, line };
      checkpoint(script);
      return script;
    }
    const printed = printedSimpleLines(lists, separators, this.budget);
    scriptSeparators.set(lists, Object.freeze(separators));
    return { lists, line, ...printed };
  }

  pipeline(): Pipeline {
    this.budget.admit();
    let negate = false;
    let timing: Pipeline["timing"];
    while (this.is("!") || this.is("time")) {
      if (this.is("!")) {
        negate = !negate;
        this.advance();
      } else {
        this.advance();
        timing = "default";
        if (this.is("-p")) {
          timing = "portable";
          this.advance();
        }
        if (this.is("--")) this.advance();
      }
    }
    const commands = [this.command()];
    while (this.is("|") || this.is("|&")) {
      const operator = this.advance();
      if (operator.value === "|&") {
        this.budget.admit(3);
        commands.at(-1)!.redirects.push({
          descriptor: 2, operator: ">&", implicitPipeline: true,
          target: { offset: operator.offset, plain: "1", spelling: "1", parts: [{ kind: "text", value: "1", quoted: false }] },
        });
      }
      this.newlines();
      commands.push(this.command());
    }
    return { commands, negate, ...(timing ? { timing } : {}) };
  }

  command(): Command {
    this.expandAlias();
    if (++this.nesting + this.lexer.depth > this.lexer.budget.maxSyntaxDepth) this.error(`Syntax nesting exceeds ${this.lexer.budget.maxSyntaxDepth}`);
    this.budget.admit();
    const line = this.lexer.lineAt(this.current.offset);
    const curVal = this.current.value;
    const trackOpen = curVal === "{" || curVal === "if" || curVal === "while" || curVal === "until" || curVal === "for" || curVal === "case";
    if (trackOpen) this.openCommands.push({ name: curVal, line });
    try {
      const command = this.commandInner();
      this.budget.admit();
      command.line ??= line;
      // Function quotes are decoded when parsed, even if execution changes locale.
      if (command.kind === "function") {
        command.body.byteLocale = this.lexer.byteLocale;
        detachFunctionSyntax(command);
      }
      return command;
    } finally {
      this.nesting--;
      if (trackOpen) this.openCommands.pop();
    }
  }

  commandInner(): Command {
    this.budget.admit();
    const arithmeticSecondOpen = this.is("(") ? this.lexer.peekAfterContinuation(this.current.offset + 1) : -1;
    const arithmeticCommandEnd = arithmeticSecondOpen !== -1 && this.lexer.source[arithmeticSecondOpen] === "("
      ? arithmeticEnd(this.lexer.source, arithmeticSecondOpen + 1, true, this.lexer.budget.maxSyntaxDepth) : -1;
    let command: Command;
    if (this.is("coproc")) {
      if (!this.lexer.syntax.listTerminators.length) this.error("coproc requires background jobs");
      this.advance();
      let name = "COPROC";
      if (this.current.kind === "word" && isShellIdentifier(this.current.value)
        && ["{", "(", "if", "case", "while", "until", "for", "select", "[["].includes(this.peek().value)) {
        name = this.advance().value;
      }
      command = { kind: "coproc", name, body: this.command(), redirects: [] };
    } else if (this.is("[[")) {
      const start = this.current.end;
      this.lexer.conditional = true;
      this.advance();
      let nodes = 0;
      const grouped = new WeakSet<ConditionalExpression>();
      const admit = (): void => { if (nodes >= 4096) this.error("Conditional syntax exceeds 4096 nodes"); nodes++; };
      const operand = (): Word => {
        if (this.current.kind !== "word" || this.is("]]")) this.error("Expected conditional operand");
        return this.advance().word!;
      };
      const primary = (depth: number): ConditionalExpression => {
        if (depth > this.lexer.budget.maxSyntaxDepth) this.error(`Conditional syntax nesting exceeds ${this.lexer.budget.maxSyntaxDepth}`);
        if (this.is("!")) {
          admit();
          this.advance();
          const expression = primary(depth + 1);
          if (expression.kind === "not" && !grouped.has(expression)) return expression.operand;
          this.budget.admit();
          return { kind: "not", operand: expression };
        }
        if (this.is("(")) { this.advance(); const expression = disjunction(depth + 1); this.expect(")"); grouped.add(expression); return expression; }
        admit();
        this.budget.admit();
        const first = operand();
        if (conditionalBinary.has(this.current.value)) {
          const operator = this.current.value;
          this.lexer.conditionalPattern = operator === "=~" ? "regex" : ["=", "==", "!="].includes(operator) ? "pattern" : undefined;
          this.advance();
          this.lexer.conditionalPattern = undefined;
          return { kind: "binary", operator, left: first, right: operand() };
        }
        if (first.plain !== undefined && conditionalUnary.has(first.plain) && this.current.kind === "word" && !this.is("]]")) return { kind: "unary", operator: first.plain, operand: operand() };
        return { kind: "nonempty", operand: first };
      };
      const conjunction = (depth: number): ConditionalExpression => {
        let expression = primary(depth);
        while (this.is("&&")) { admit(); this.budget.admit(); this.advance(); expression = { kind: "and", left: expression, right: primary(depth) }; }
        return expression;
      };
      const disjunction = (depth: number): ConditionalExpression => {
        let expression = conjunction(depth);
        while (this.is("||")) { admit(); this.budget.admit(); this.advance(); expression = { kind: "or", left: expression, right: conjunction(depth) }; }
        return expression;
      };
      const expression = disjunction(1);
      if (!this.is("]]")) this.error("Expected ]]");
      const source = this.lexer.source.slice(start, this.current.offset);
      this.lexer.conditional = false;
      this.advance();
      command = { kind: "conditional", expression, source, redirects: [] };
    } else if (arithmeticCommandEnd !== -1) {
      const start = arithmeticSecondOpen + 1;
      const end = arithmeticCommandEnd;
      const source = this.lexer.source.slice(start, end);
      command = { kind: "arithmetic", expression: prepareArithmetic(source, this.budget), source, redirects: [] };
      this.lexer.position = this.lexer.peekAfterContinuation(end + 1) + 1;
      this.lookahead = undefined;
      this.current = this.lexer.next();
    } else if (this.is("(") || this.is("{")) {
      const subshell = this.is("(");
      this.advance();
      const body = this.script(new Set([subshell ? ")" : "}"]));
      if (!body.lists.length) this.error("Empty compound command", !subshell);
      this.expect(subshell ? ")" : "}", !subshell);
      command = { kind: subshell ? "subshell" : "group", body, redirects: [] };
    } else if (this.is("if")) {
      this.advance();
      const branches: { condition: Script; body: Script }[] = [];
      while (true) {
        const condition = this.nonemptyScript(new Set(["then"]));
        this.expect("then", true);
        const body = this.nonemptyScript(new Set(["elif", "else", "fi"]));
        this.budget.admit();
        branches.push({ condition, body });
        if (!this.is("elif")) break;
        this.advance();
      }
      let otherwise: Script | undefined;
      if (this.is("else")) {
        this.advance();
        otherwise = this.nonemptyScript(new Set(["fi"]));
      }
      this.expect("fi", true);
      command = { kind: "if", branches, ...(otherwise ? { otherwise } : {}), redirects: [] };
    } else if (this.is("case")) {
      this.advance();
      if (!this.current.word) this.error("Expected case subject");
      const subject = this.advance().word!;
      this.newlines();
      this.expect("in", true);
      this.newlines();
      const clauses: CaseClause[] = [];
      while (!this.is("esac")) {
        if (this.isEnd()) this.error("Expected case pattern", true);
        if (this.is("(")) this.advance();
        const patterns: Word[] = [];
        while (true) {
          if (!this.current.word) this.error("Expected case pattern");
          patterns.push(this.advance().word!);
          if (!this.is("|")) break;
          this.advance();
        }
        this.expect(")");
        const body = this.script(new Set([";;", ";&", ";;&", "esac"]));
        if (![";;", ";&", ";;&", "esac"].includes(this.current.value)) this.error("Expected case terminator", true);
        const terminator = this.current.value as CaseClause["terminator"];
        this.budget.admit();
        clauses.push({ patterns, body, terminator });
        if (terminator === "esac") break;
        this.advance();
        this.newlines();
      }
      this.expect("esac", true);
      command = { kind: "case", subject, clauses, redirects: [] };
    } else if (this.is("while") || this.is("until")) {
      const kind = this.advance().value as "while" | "until";
      const condition = this.nonemptyScript(new Set(["do"]));
      this.expect("do", true);
      const body = this.nonemptyScript(new Set(["done"]));
      this.expect("done", true);
      command = { kind, condition, body, redirects: [] };
    } else if (this.is("for") && this.peek().value === "(" && this.lexer.source[this.lexer.peekAfterContinuation(this.peek().offset + 1)] === "(") {
      this.advance();
      const start = this.lexer.peekAfterContinuation(this.current.offset + 1) + 1;
      let partStart = start;
      let depth = 0;
      let end = start;
      let quote = "";
      let ansiQuote = false;
      const quotedSubstitutions: number[] = [];
      this.budget.admit(4);
      const sources: string[] = [];
      for (; end < this.lexer.source.length; end++) {
        this.budget.admit();
        const character = this.lexer.source[end];
        if (character === "\\" && (quote !== "'" || ansiQuote)) { end++; continue; }
        if (quote === '"' && character === "$" && this.lexer.source[end + 1] === "(") {
          if (quotedSubstitutions.length >= 64) this.error("Syntax nesting exceeds 64");
          quotedSubstitutions.push(depth);
          depth++;
          end++;
          quote = "";
          continue;
        }
        if (quote) {
          if (character === quote) quote = "";
          continue;
        }
        if (character === "'" || character === '"' || character === "`") {
          quote = character;
          ansiQuote = character === "'" && this.lexer.source[end - 1] === "$";
          continue;
        }
        if (character === "(") depth++;
        else if (character === ")") {
          if (!depth && this.lexer.source[this.lexer.peekAfterContinuation(end + 1)] === ")") break;
          if (--depth < 0) this.error("Unterminated arithmetic for", true);
          if (quotedSubstitutions.at(-1) === depth) { quotedSubstitutions.pop(); quote = '"'; }
        } else if (character === ";" && !depth) {
          if (sources.length === 2) this.error("Arithmetic for requires three expressions");
          sources.push(this.lexer.source.slice(partStart, end));
          partStart = end + 1;
        }
      }
      if (quote || end === this.lexer.source.length) this.error("Unterminated arithmetic for", true);
      if (sources.length !== 2) this.error("Arithmetic for requires three expressions");
      sources.push(this.lexer.source.slice(partStart, end));
      const expressions = sources.map(source => source.trim() ? prepareArithmetic(source, this.budget) : undefined) as [ArithmeticProgram | undefined, ArithmeticProgram | undefined, ArithmeticProgram | undefined];
      this.lexer.position = this.lexer.peekAfterContinuation(end + 1) + 1;
      this.lookahead = undefined;
      this.current = this.lexer.next();
      if (this.is(";")) this.advance();
      this.newlines();
      this.expect("do", true);
      const body = this.nonemptyScript(new Set(["done"]));
      this.expect("done", true);
      command = { kind: "arithmetic-for", expressions, body, redirects: [] };
    } else if (this.is("for") || this.is("select")) {
      const kind = this.advance().value as "for" | "select";
      const name = this.advance().value;
      if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/u.test(name)) this.error(`Invalid ${kind} variable`);
      this.newlines();
      let words: Word[] | undefined;
      if (this.is("in")) {
        this.advance();
        words = [];
        while (this.current.kind === "word") words.push(this.advance().word!);
      }
      if (this.is(";") || this.is("\n")) this.advance();
      else if (words) this.error(`Expected ${kind} separator`, true);
      this.newlines();
      this.expect("do", true);
      const body = this.nonemptyScript(new Set(["done"]));
      this.expect("done", true);
      command = { kind, name, ...(words ? { words } : {}), body, redirects: [] };
    } else if (this.is("function")) {
      this.advance();
      if (this.current.kind !== "word" || !this.current.value) this.error("Invalid function name");
      const name = this.advance().value;
      if (this.is("(") && this.peek().value === ")") {
        this.advance();
        this.expect(")");
      }
      this.newlines();
      if (!["{", "(", "if", "case", "while", "until", "for", "select", "[["].includes(this.current.value)) this.error("Expected function body");
      this.hasFunction = true; command = { kind: "function", name, body: this.command(), redirects: [] };
    // Bracketed words must reach assignment scanning before interpreting a following parenthesis.
    } else if (this.current.kind === "word" && !this.current.value.includes("[") && this.peek().value === "(" && !compoundHead(this.current.word!, this.budget)) {
      const name = this.advance().value;
      if (!name) this.error("Invalid function name");
      this.expect("(");
      this.expect(")");
      this.newlines();
      if (!["{", "(", "if", "case", "while", "until", "for", "select", "[["].includes(this.current.value)) this.error("Expected function body");
      this.hasFunction = true; command = { kind: "function", name, body: this.command(), redirects: [] };
    } else {
      if (UNEXPECTED_SIMPLE_KEYWORDS.has(this.current.value)) this.error(`Unexpected or unsupported keyword ${this.current.value}`);
      const words: Word[] = [];
      const redirects: Redirect[] = [];
      let line: number | undefined;
      let allAssignmentsSoFar = true;
      let indexedDeclaration: boolean | undefined;
      let hasArrayAssignment = false;
      let hasNonAssignment = false;
      while (true) {
        if (this.aliases?.size && (this.aliasNextWords?.has(this.current) || allAssignmentsSoFar)) {
          // Quoting skips this word without consuming trailing-blank continuation.
          // Process substitutions are marked quoted only to prevent field splitting.
          if (this.aliasNextWords?.delete(this.current) && this.current.word?.parts.some(part => part.quoted && part.kind !== "process-substitution")) {
            this.aliasNextWords.add(this.peek());
          } else this.expandAlias();
        }
        const wordLine = this.lexer.lineAt(Math.max(this.current.offset, this.current.end - 1));
        const redirect = this.redirect();
        if (redirect) { line ??= redirect.line; redirects.push(redirect); }
        else if (this.current.kind === "word") {
          line ??= wordLine;
          let word = allAssignmentsSoFar || (indexedDeclaration ??= isIndexedDeclarationWords(words))
            ? this.assignmentWord() : this.advance().word!;
          let wordIsArrayAssign = false;
          const head = this.is("(") ? compoundHead(word, this.budget) : undefined;
          if (head) {
            this.advance();
            const entries: ArrayEntry[] = [];
            this.newlines();
            while (this.current.kind === "word") {
              const original = this.assignmentWord(true);
              const entry = compoundEntry(original, this.budget, source => parseArraySubscript(source, this.budget, this.lexer.byteLocale, this.lexer.depth, this.lexer.byteSource, this.lexer.syntax, this.lexer.extglob), (source, start) => { const lexer = new Lexer(this.budget, source, this.lexer.depth, [], 0, this.lexer.byteLocale, undefined, false, undefined, 0, false, undefined, this.lexer.byteSource, this.lexer.syntax, this.aliases, this.lexer.extglob); lexer.position = start; lexer.word("]"); return lexer.source[lexer.position] === "]" ? lexer.position : -1; });
              if (entry.index) { this.budget.admit(); compoundEntryWords.set(entry, original); }
              entries.push(entry);
              this.newlines();
            }
            if (!this.is(")")) this.error("Unsupported indexed-array compound assignment");
            const end = this.advance().end;
            this.budget.admit(2);
            word = { offset: word.offset, parts: word.parts, spelling: this.lexer.source.slice(word.offset, end) };
            setArrayAssignment(word, { kind: "compound", ...head, entries });
            wordIsArrayAssign = true;
          } else if (allAssignmentsSoFar && word.spelling !== undefined && word.spelling.includes("[")) {
            const assignment = elementAssignment(word, this.budget, source => parseArraySubscript(source, this.budget, this.lexer.byteLocale, this.lexer.depth, this.lexer.byteSource, this.lexer.syntax, this.lexer.extglob), (source, start) => { const lexer = new Lexer(this.budget, source, this.lexer.depth, [], 0, this.lexer.byteLocale, undefined, false, undefined, 0, false, undefined, this.lexer.byteSource, this.lexer.syntax, this.aliases, this.lexer.extglob); lexer.position = start; lexer.word("]"); return lexer.source[lexer.position] === "]" ? lexer.position : -1; });
            if (assignment) {
              setArrayAssignment(word, assignment);
              wordIsArrayAssign = true;
            }
          }
          const isScalarOrArrayAssign = wordIsArrayAssign || (allAssignmentsSoFar && Boolean(scalarAssignmentName(word)));
          if (wordIsArrayAssign) hasArrayAssignment = true;
          if (!isScalarOrArrayAssign) {
            allAssignmentsSoFar = false;
            hasNonAssignment = true;
          }
          words.push(word);
        }
        else break;
      }
      if (!words.length && !redirects.length) this.error("Expected command");
      if (hasArrayAssignment && hasNonAssignment && !isIndexedDeclarationWords(words)) this.error("Indexed-array command prefixes are unsupported");
      return { kind: "simple", words, redirects, line: line ?? 1, _cachedConstArgs: undefined, _cachedConstEchoRedirect: undefined, _cachedPlainArgs: undefined, _cachedSlice1: undefined } as Command;
    }
    let redirect: Redirect | undefined;
    while ((redirect = this.redirect())) command.redirects.push(redirect);
    return command;
  }

  nonemptyScript(stops: Set<string>): Script {
    const script = this.script(stops);
    if (!script.lists.length) this.error("Expected nonempty compound list", true);
    return script;
  }

  redirect(): Redirect | undefined {
    let descriptor: number | string | undefined;
    const c0 = this.current.value.charCodeAt(0);
    if (this.current.kind === "word" && c0 >= 48 && c0 <= 57 && /^\d+$/u.test(this.current.value)) {
      const next = this.peek();
      if (next.kind === "operator" && REDIRECT_FD_NEXT_SET.has(next.value) && this.current.end === next.offset) descriptor = Number(this.advance().value);
    }
    const name = this.current.value || this.current.word?.spelling || "";
    if (this.current.kind === "word" && name.startsWith("{") && name.endsWith("}") && variableTarget(name.slice(1, -1))) {
      const next = this.peek();
      if (next.kind === "operator" && REDIRECT_FD_NEXT_SET.has(next.value) && this.current.end === next.offset) {
        descriptor = name.slice(1, -1);
        this.advance();
      }
    }
    if (this.current.kind !== "operator" || !REDIRECT_OPS_SET.has(this.current.value)) return undefined;
    this.budget.admit();
    const operator = this.advance().value;
    const explicitDescriptor = descriptor !== undefined;
    descriptor ??= operator.startsWith("<") ? 0 : 1;
    if (typeof descriptor === "number" && (!Number.isSafeInteger(descriptor) || descriptor > 255)) this.error("File descriptor must be between 0 and 255");
    if (!this.current.word) this.error("Expected redirect target");
    const lexer = this.lexer;
    const target = this.advance();
    const rLine = lexer.lineAt(Math.max(target.offset, target.end - 1));
    const isMove = (operator === "<&" || operator === ">&") && lexer.source[target.end - 1] === "-";
    return (!explicitDescriptor && !isMove && !target.document) ? ({ descriptor, operator, target: target.word!, line: rLine, _cachedRedirectFile: undefined } as Redirect) : ({ descriptor, ...(explicitDescriptor ? { explicitDescriptor: true } : {}), operator, target: target.word!, line: rLine, ...(isMove ? { move: true } : {}), ...(target.document ? { document: target.document } : {}), _cachedRedirectFile: undefined } as Redirect);
  }
}

export function parseCompoundArrayValue(source: string, byteLocale: boolean, byteSource: boolean, syntax: CapturedShellSyntax = defaultSyntax, budget = new ParseBudget(), extglob = false): readonly ArrayEntry[] {
  const lexer = new Lexer(budget, source, 0, [], 0, byteLocale, undefined, false, undefined, 0, false, undefined, byteSource, syntax, undefined, extglob);
  if (lexer.next().value !== "(") throw new ShellSyntaxError("Expected indexed-array compound value", 0);
  const entries: ArrayEntry[] = [];
  for (let token = lexer.next(); token.kind !== "end" && token.value !== ")"; token = lexer.next()) {
    if (token.value === "\n") continue;
    if (token.kind !== "word") throw new ShellSyntaxError("Unsupported indexed-array compound value", token.offset);
    const entry = compoundEntry(token.word!, budget, source => parseArraySubscript(source, budget, byteLocale, 0, byteSource, syntax, extglob), (source, start) => { const scanner = new Lexer(budget, source, 0, [], 0, byteLocale, undefined, false, undefined, 0, false, undefined, byteSource, syntax, undefined, extglob); scanner.position = start; scanner.word("]"); return scanner.source[scanner.position] === "]" ? scanner.position : -1; });
    if (entry.index) { budget.admit(); compoundEntryWords.set(entry, token.word!); }
    entries.push(entry);
  }
  return entries;
}

export function parseShell(source: string, depth = 0, options: ShellParseOptions | ShellSyntaxDeclarations = {}, syntax?: ShellSyntaxDeclarations): Script {
  const budget = new ParseBudget("maxParseUnits" in options ? options.maxParseUnits : undefined, undefined, undefined, "maxSyntaxDepth" in options ? options.maxSyntaxDepth : Infinity);
  const captured = captureShellSyntax(syntax === undefined ? (("maxParseUnits" in options || "maxSyntaxDepth" in options || "extglob" in options || "byteLocale" in options) ? undefined : options as ShellSyntaxDeclarations) : syntax);
  const warnings: string[] = [];
  const script = parseSource(source, depth, warnings, 0, "byteLocale" in options && !!options.byteLocale, budget, false, undefined, false, captured, undefined, "extglob" in options && !!options.extglob);
  budget.admit();
  return { ...script, ...(warnings.length ? { warnings } : {}) };
}

export function parseIndexedDeclaration(source: string, budget: ParseBudget, byteLocale: boolean, depth: number, syntax: CapturedShellSyntax = defaultSyntax, extglob = false) {
  const bracket = source.indexOf("[");
  if (bracket < 0 || !isShellIdentifier(source.slice(0, bracket))) return undefined;
  const lexer = new Lexer(budget, source, depth, [], 0, byteLocale, undefined, false, undefined, 0, false, undefined, false, syntax, undefined, extglob);
  lexer.position = bracket + 1;
  const word = lexer.word("]");
  const end = lexer.position;
  if (source[end] !== "]" || end === bracket + 1) return undefined;
  const append = source[end + 1] === "+";
  const equals = end + (append ? 2 : 1);
  if (end + 1 !== source.length && source[equals] !== "=") return undefined;
  return {
    name: source.slice(0, bracket),
    index: stringIndex(source.slice(bracket + 1, end), budget, word),
    append,
    valueOffset: source[equals] === "=" ? equals + 1 : undefined,
  };
}

export function parseArraySubscript(source: string, budget: ParseBudget, byteLocale = false, depth = 0, byteSource = false, syntax: CapturedShellSyntax = defaultSyntax, extglob = false, expanded = false): Word {
  const lexer = new Lexer(budget, source, depth, [], 0, byteLocale, undefined, false, undefined, 0, false, undefined, byteSource, syntax, undefined, extglob);
  lexer.expandedSubscript = expanded;
  return lexer.word("\0");
}

export function* parseCompletionWords(source: string, separators: string, budget: ParseBudget, byteLocale: boolean, depth: number, syntax: CapturedShellSyntax = defaultSyntax, extglob = false, byteSource = false): Generator<Word> {
  const lexer = new Lexer(budget, source, depth, [], 0, byteLocale, undefined, false, undefined, 0, false, undefined, byteSource, syntax, undefined, extglob);
  lexer.completionWordList = true;
  while (lexer.position < source.length) {
    budget.admit();
    if (separators.includes(source[lexer.position]!)) { lexer.position++; continue; }
    yield lexer.word(separators || "\0");
  }
}

export function parseArithmeticExpansion(source: string, budget: ParseBudget, byteLocale = false, depth = 0, line = 1, syntax?: ShellSyntaxDeclarations, extglob = false): Word {
  const lexer = new Lexer(budget, source, depth, [], line - 1, byteLocale, undefined, false, undefined, 0, false, undefined, false, captureShellSyntax(syntax), undefined, extglob);
  return lexer.word("\0", true, false, false, true);
}

export function parseBraceWord(source: string, opaque: ReadonlyMap<number, ShellValue>, budget: ParseBudget): Word {
  budget.admit(source.length + 1);
  const lexer = new Lexer(budget, source, 0);
  lexer.braceReplay = opaque;
  return lexer.word();
}

export function hereDocumentWords(document: HereDocument, line: number, byteLocale: boolean, warnings: string[], budgetOrSyntax: ParseBudget | ShellSyntaxDeclarations = new ParseBudget(), syntax?: ShellSyntaxDeclarations, extglob = false): Generator<Word> {
  const budget = budgetOrSyntax instanceof ParseBudget ? budgetOrSyntax : new ParseBudget();
  const captured = captureShellSyntax(syntax === undefined ? (budgetOrSyntax instanceof ParseBudget ? hereDocumentSyntax.get(document) : budgetOrSyntax) : syntax);
  const values = documentValues.get(document);
  return (function* () {
  if (document.quoted || literalDocuments.has(document)) {
    let start = 0;
    for (const [position, value] of values ?? []) {
      budget.admit(4);
      if (start < position) yield { offset: document.offset, parts: [{ kind: "text", value: document.body.slice(start, position), quoted: true, ...(document.byteSource ? { byteValue: shellValueFromBytes(latin1Bytes(document.body.slice(start, position))) } : {}) }] };
      yield { offset: document.offset, parts: [{ kind: "text", value: shellValueText(value), byteValue: value, quoted: true }] };
      start = position + 1;
    }
    budget.admit(2);
    yield { offset: document.offset, parts: [{ kind: "text", value: document.body.slice(start), quoted: true, ...(document.byteSource ? { byteValue: shellValueFromBytes(latin1Bytes(document.body.slice(start))) } : {}) }] };
  } else {
    const cached = parsedDocuments.get(document);
    if (cached && cached.body === document.body && cached.depth === document.depth && cached.byteSource === document.byteSource
      && cached.line === line && cached.byteLocale === byteLocale && cached.syntax === captured && cached.extglob === extglob
      && cached.maxSyntaxDepth === budget.maxSyntaxDepth) {
      for (const step of cached.steps) {
        budget.admit(step.units);
        if (step.word) yield step.word;
      }
      return;
    }
    const entry: NonNullable<typeof cached> = {
      body: document.body, depth: document.depth, byteSource: document.byteSource,
      line, byteLocale, syntax: captured, extglob, maxSyntaxDepth: budget.maxSyntaxDepth,
      steps: [],
    };
    let reusable = true;
    let before = budget.admittedUnits;
    let warningStart = warnings.length;
    budget.admit();
    const words = new Lexer(budget, document.body, document.depth, warnings, line - 1, byteLocale, line, false, undefined, 0, false, values, document.byteSource, captured, undefined, extglob).documentWords();
    while (true) {
      const next = words.next();
      if (warnings.length !== warningStart) reusable = false;
      if (reusable) entry.steps.push({ word: next.done ? undefined : next.value, units: budget.admittedUnits - before });
      if (next.done) break;
      yield next.value;
      // Evaluation between yields can parse more syntax and consume warnings.
      before = budget.admittedUnits;
      warningStart = warnings.length;
    }
    // Keep warning-producing documents on the lazy parser path: a parse limit
    // may fail within a word after its warning has already been emitted.
    if (reusable) parsedDocuments.set(document, entry);
  }
  })();
}

export function parseShellUnit(source: string, position = 0, byteLocale = false, budgetOrByteSource: ParseBudget | boolean = new ParseBudget(), lineIndexOrSyntax?: SourceLineIndex | ShellSyntaxDeclarations, sourceValues?: ReadonlyMap<number, ByteShellValue>, byteSource = false, syntax?: ShellSyntaxDeclarations, aliases?: ReadonlyMap<string, string>, extglob = false): { script: Script; next: number } {
  const budget = budgetOrByteSource instanceof ParseBudget ? budgetOrByteSource : new ParseBudget();
  const lineIndex = lineIndexOrSyntax instanceof SourceLineIndex ? lineIndexOrSyntax : (source.includes("\n") ? new SourceLineIndex(source, budget) : undefined);
  const captured = captureShellSyntax(syntax === undefined ? (lineIndexOrSyntax instanceof SourceLineIndex ? undefined : lineIndexOrSyntax) : syntax);
  const raw = typeof budgetOrByteSource === "boolean" ? budgetOrByteSource : byteSource;
  const warnings: string[] = [];
  budget.admit();
  if (lineIndex && (lineIndex.source !== source || lineIndex.budget !== budget)) throw new TypeError("Source line index belongs to a different source or parse budget");
  const parser = new Parser(budget, source, 0, warnings, 0, position, byteLocale, false, lineIndex, 0, false, sourceValues, raw, captured, aliases, extglob);
  const script = parser.script(EMPTY_STOPS_SET, true);
  const next = parser.current.end;
  const nul = source.slice(position, next).indexOf("\0");
  if (nul >= 0) throw new ShellSyntaxError("NUL bytes are not valid shell source", position + nul);
  budget.admit(2);
  return { script: warnings.length ? { ...script, warnings } : script, next };
}

export function parseShellInputUnit(source: string, byteLocale = false, budgetOrSyntax: ParseBudget | ShellSyntaxDeclarations = new ParseBudget(), suppliedLineIndex?: SourceLineIndex, syntax?: ShellSyntaxDeclarations, aliases?: ReadonlyMap<string, string>, extglob = false, progress?: ShellInputProgress): { script: Script; next: number } | undefined {
  const budget = budgetOrSyntax instanceof ParseBudget ? budgetOrSyntax : new ParseBudget();
  const lineIndex = suppliedLineIndex ?? new SourceLineIndex(source, budget);
  const captured = captureShellSyntax(syntax === undefined ? (budgetOrSyntax instanceof ParseBudget ? undefined : budgetOrSyntax) : syntax);
  const warnings: string[] = [];
  try {
    budget.admit();
    if (lineIndex.source !== source || lineIndex.budget !== budget) throw new TypeError("Source line index belongs to a different source or parse budget");
    const parser = new Parser(budget, source, 0, warnings, 0, 0, byteLocale, true, lineIndex, 0, false, undefined, false, captured, aliases, extglob, progress);
    const script = parser.script(new Set(), true);
    budget.admit(2);
    return { script: { ...script, ...(warnings.length ? { warnings } : {}) }, next: parser.current.end };
  } catch (error) {
    if (error instanceof IncompleteShellInput) return undefined;
    if (error instanceof ShellSyntaxError && (/^Unterminated|^Trailing escape/u.test(error.reason) || (error.offset >= source.length && !/Unsupported|unsupported|nesting|exceeds/u.test(error.reason)))) return undefined;
    throw error;
  }
}

function parseSource(source: string, depth: number, warnings: string[], lineOffset: number, byteLocale: boolean, budget: ParseBudget, ordinaryBacktick = false, sourceValues?: ReadonlyMap<number, ByteShellValue>, byteSource = false, syntax: CapturedShellSyntax = defaultSyntax, aliases?: ReadonlyMap<string, string>, extglob = false): Script {
  budget.admit();
  const warningCount = warnings.length;
  let parser: Parser | undefined;
  try {
    parser = new Parser(budget, source, depth, warnings, lineOffset, undefined, byteLocale, false, undefined, 0, ordinaryBacktick, sourceValues, byteSource, syntax, aliases, extglob);
    const script = parser.script(new Set(), false, ordinaryBacktick);
    if (parser.current.kind !== "end") parser.error("Unexpected token");
    return script;
  } catch (error) {
    const unexpectedOperator = ordinaryBacktick && error instanceof ShellSyntaxError
      && error.reason === "Expected command" && parser?.current.kind === "operator" ? parser.current : undefined;
    if (!(error instanceof ShellSyntaxError) || (!(error instanceof CompoundListEofError) && !(ordinaryBacktick && error.unclosedQuote) && !unexpectedOperator) || warnings.length !== warningCount) throw error;
    const prefix = parser?.completedInput;
    budget.admit(6 + (prefix?.count ?? 0));
    const lists = prefix?.lists.slice(0, prefix.count) ?? [];
    const errorLine = source.slice(0, error.offset).split("\n").length;
    const line = unexpectedOperator ? lineOffset + errorLine
      : error.unclosedQuote?.line ?? lineOffset + source.split("\n").length + Number(!source.endsWith("\n"));
    const part: WordPart = unexpectedOperator
      ? { kind: "token-substitution-error", token: unexpectedOperator.value, source: source.split("\n")[errorLine - 1]!, line, quoted: true }
      : error.unclosedQuote
      ? { kind: "quote-substitution-eof", quote: error.unclosedQuote.quote, line, quoted: true }
      : { kind: "compound-substitution-eof", line, quoted: true };
    lists.push({ pipelines: [{ negate: false, commands: [{ kind: "simple", line, redirects: [], words: [{ offset: source.length, parts: [part] }] }] }], operators: [] });
    return { lists, line: prefix?.line ?? lineOffset + 1 };
  }
}
