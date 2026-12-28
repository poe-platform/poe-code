import { sourceInput } from './source-input.js';
import { formatShell } from './display.js';
import type { Alias } from './alias.js';
import { compileBraces, selectBrace, type BraceExpression } from './brace.js';
import { sampleDynamic, readVariable, type Variables, type VariableState } from './variable.js';
import { valueBytes, valueFromBytes, sliceValue, joinValues, valueCharacters, equalValues, indexValue, quoteLiteral, type Value } from './value.js';
export type WordPart = { kind: "text" | "variable" | "length" | "tilde"; value: string; quoted: boolean; braced?: true }
  | { kind: "bytes"; value: number[]; quoted: boolean }
  | { kind: "substitution"; script: number; quoted: boolean; warning?: Value; spelling?: Value }
  | { kind: "process"; script: number; mode: "r" | "w"; quoted: false }
  | { kind: 'bad-substitution'; source: Value; quoted: boolean; diagnostic?: Value; errexitStatus?: 2 }
  | { kind: "arithmetic"; word: Word; quoted: boolean }
  | { kind: "arithmetic-subscript"; word: Word }
  | { kind: "parameter"; name: string; indirect?: true; subscript?: Word; label?: Value; length?: true; indices?: true; invalidTransform?: Value; operator: "" | "-" | "+" | "=" | "?" | "#" | "##" | "%" | "%%" | ":" | "^" | "^^" | "," | ",," | "/" | "//" | "/#" | "/%" | "@" | "*" | "@P" | "@Q" | "@E" | "@U" | "@u" | "@L" | "@a" | "@A" | "@K" | "@k" | "@invalid"; colon: boolean; quoted: boolean; word: Word };
export interface Expansion { fields: Value[]; patterns: Value[]; pattern: Value; value: Value; present: boolean; whitespace: boolean; quotedEmpty?: true; regex?: { value: Value; quoted: boolean }[] }
export type ExpansionMode = "fields" | "scalar" | "assignment" | "pattern" | "message" | "replacement" | "regex";
export interface Word {
  parts: WordPart[];
  endLine?: number;
  assignment: string | null;
  plain: string | null;
  spelling?: (Value | { script: number; operator?: "<" | ">" })[];
  replacementStart?: number;
  braces?: BraceExpression;
  array?: { error?: 'bad array subscript' | 'cannot assign list to array member'; compound: boolean; elements: { subscript: number | null; value: number; append: boolean; label: Value; brace?: number }[]; words: Word[]; label: Value };
}
export type Redirection = { fd: number; variable?: Value; word: Word; operatorSpelling?: string; move?: true } & (
  { operator: "<" | ">" | ">>" | "<>" | "<&" | ">&" | "<<<" } |
  { operator: "<<" | "<<-"; delimiter: Value; offset: number; line: number; callLine?: number; endLine: number; spelling: (Value | { script: number; operator?: "<" | ">" })[]; document: Value }
);
export type ConditionalNode = ({ kind: 'not'; operand: number }
  | { kind: 'and' | 'or'; left: number; right: number }
  | { kind: 'test'; operator: string; words: number[] }) & { parentheses?: number };
type CommandBody = (
  | { kind: "simple"; words: Word[] }
  | { kind: 'conditional'; words: Word[]; nodes: ConditionalNode[]; root: number }
  | { kind: "arithmetic-command"; expression: Word }
  | { kind: "arithmetic-for"; expressions: Word[]; body: number }
  | { kind: "group"; body: number }
  | { kind: "time"; body: number; portable: boolean }
  | { kind: "subshell"; body: number }
  | { kind: "pipeline"; stages: number[] }
  | { kind: 'coproc'; words: Word[]; body: number }
  | { kind: "function"; name: Value; invalidName: boolean; body: number }
  | { kind: "for" | "select"; name: Value; words: Word[] | null; body: number }
  | { kind: "case"; words: Word[]; clauses: { patterns: number[]; body: number; ending: ";;" | ";&" | ";;&" }[] }
  | { kind: "if"; branches: { condition: number; body: number }[]; otherwise: number | null }
  | { kind: "while" | "until"; condition: number; body: number }
);
export type Command = CommandBody & {
  offset: number;
  line: number;
  callLine?: number;
  endLine: number;
  negate: boolean;
  redirects: Redirection[];
};
export interface AndOr {
  commands: Command[];
  operators: ("&&" | "||")[];
  newline?: true;
  background?: true;
}
export interface Translation { literal: boolean; values: { message: Value; value: Value | null }[] }
export interface Script { lists: AndOr[]; warnings?: { offset: number; message: Value }[]; translation?: { message: Value; offset: number }; functionBody?: Command; next?: number; error?: Value; grammarError?: true; backtick?: { prompt?: true; arrayDepth?: number; translation?: Translation; lineOffset?: number; callOffset?: number; units: Value[]; offsets: number[]; depth: number; byteLocale?: boolean; locations?: [number, number][]; lines?: [number, number, number, number?][] } }

export function parameterPart(part: WordPart | undefined): Extract<WordPart, { kind: 'parameter' }> | undefined {
  if (part?.kind === 'parameter') return part;
  if ((part?.kind === 'variable' || part?.kind === 'length') && identifier(part.value))
    return { kind: 'parameter', name: part.value, operator: '', colon: false, quoted: part.quoted,
      ...(part.kind === 'length' ? { length: true } : {}), word: { parts: [], assignment: null, plain: '' } };
}

export function arrayElements(array: NonNullable<Word['array']>, expanded: boolean): NonNullable<Word['array']>['elements'] {
  return expanded ? array.elements.map(element => element.brace === undefined ? element : { subscript: null, value: element.brace, append: false, label: '' }) : array.elements;
}

export function wordAt(command: Command, index: number, redirect: boolean, path: readonly number[] = [], element?: number, variant?: number): Word | undefined {
  let word = redirect ? command.redirects[index]?.word
    : command.kind === 'arithmetic-command' ? index === 0 ? command.expression : undefined
    : command.kind === 'arithmetic-for' ? command.expressions[index]
    : command.kind === "simple" || command.kind === "for" || command.kind === "select" || command.kind === "case" || command.kind === 'conditional' || command.kind === 'coproc' ? command.words?.[index] : undefined;
  if (element !== undefined) word = word?.array?.words[element];
  if (variant !== undefined) {
    if (!word?.braces || !Number.isSafeInteger(variant) || variant < 0 || BigInt(variant) >= BigInt(word.braces.count)) return;
    word = { ...word, parts: expandTildes(selectBrace(word.braces, BigInt(variant), () => {}), null) };
  }
  for (const index of path) {
    const source: WordPart | undefined = word?.parts[index < 0 ? -index - 1 : index];
    const part = parameterPart(source) ?? source;
    if (part?.kind !== "parameter" && part?.kind !== "arithmetic" && part?.kind !== "arithmetic-subscript") return undefined;
    word = index < 0 ? part.kind === 'parameter' ? part.subscript : undefined : part.word;
  }
  return word;
}

export function identifier(value: Value): boolean {
  return typeof value === 'string' && value.length > 0 && [...value].every((character, index) =>
    character === "_" || character >= "a" && character <= "z" ||
    character >= "A" && character <= "Z" || index > 0 && character >= "0" && character <= "9");
}

export function expandTildes(parts: readonly WordPart[], assignment: string | null): WordPart[] {
  const expanded: WordPart[] = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    if (part.kind !== 'text' || part.quoted) { expanded.push(part); continue; }
    let retained = 0;
    for (let offset = index === 0 ? assignment === null ? 0 : assignment.length + 1 : 0;
      offset >= 0 && offset < part.value.length;
      offset = assignment === null ? -1 : part.value.indexOf(':~', offset)) {
      if (part.value[offset] === ':') offset++;
      const initial = index === 0 && offset === (assignment === null ? 0 : assignment.length + 1);
      if (part.value[offset] !== '~' || !initial && !(assignment !== null && offset > 0 && part.value[offset - 1] === ':')) continue;
      let end = offset + 1;
      while (end < part.value.length && part.value[end] !== '/' && part.value[end] !== ':') end++;
      // An adjacent quoted/expanded part belongs to the prefix, even if it is empty.
      if (end === part.value.length && index + 1 < parts.length) continue;
      if (retained < offset) expanded.push({ kind: 'text', value: part.value.slice(retained, offset), quoted: false });
      expanded.push({ kind: 'tilde', value: part.value.slice(offset + 1, end), quoted: false });
      retained = end; offset = end - 1;
    }
    if (retained === 0) expanded.push(part);
    else if (retained < part.value.length) expanded.push({ kind: 'text', value: part.value.slice(retained), quoted: false });
  }
  return expanded;
}

export class GrammarError extends SyntaxError {}

export class IncompleteSource extends SyntaxError {
  override name = 'IncompleteSource';
}

class TranslationParseError extends Error {
  constructor(readonly source: Value, diagnostic: string) { super(diagnostic); }
}

class SubscriptParseError extends Error {
  constructor(readonly source: Value, readonly owner: number) { super('bad substitution: unclosed array subscript'); }
}

class OperandParseError extends Error {
  constructor(readonly owner: number, readonly quote: string | null = null, readonly delimiter = quote ?? '}') { super('Unclosed decoded parameter operand'); }
}

/** Parse a complete source or one top-level input unit with its retained locale. */
export function parse(input: Value, maxSyntaxDepth?: number, scripts: Script[] = [], reference = false, inputUnit?: { compound?: true; work?: (amount: number) => void; file?: true; literal?: true; indexed?: true; prompt?: true; lineOffset?: number; offset: number; byteLocale: boolean; aliasLocale?: boolean; disabledBuiltins?: readonly string[]; aliases?: readonly Alias[]; extglob?: boolean; partial?: true; end?: number; translation?: Translation; backtick?: NonNullable<Script['backtick']> }): Script[] {
  // Text sources retain UTF-16 offsets; byte sources retain byte offsets.
  // Raw bytes are units of data, never replacement text or surrogate markers.
  const units = (value: Value): Value[] => typeof value === 'string' ? [...value]
    : value.map(byte => byte < 128 ? String.fromCharCode(byte) : [byte]);
  const lineStarts = [0];
  for (let index = 0; index < input.length; index++) if (input[index] === '\n' || input[index] === 10) lineStarts.push(index + 1);
  function sourceLine(offset: number): number {
    let start = 0, end = lineStarts.length;
    while (start < end) {
      const middle = Math.floor((start + end) / 2);
      if (lineStarts[middle]! <= offset) start = middle + 1; else end = middle;
    }
    return start + (inputUnit?.lineOffset ?? 0) + (inputUnit?.backtick?.lineOffset ?? 0);
  }
  const commandLines = new Map(inputUnit?.backtick?.lines?.map(([offset, line, endLine, callLine]) => [offset, { line: line + (inputUnit.lineOffset ?? 0), endLine: endLine + (inputUnit.lineOffset ?? 0), callLine: (callLine ?? line) + (inputUnit.lineOffset ?? 0) }]));
  let enclosingLine = inputUnit?.lineOffset ?? 0, enclosingCallLine = enclosingLine, enclosingPhysicalLine = enclosingLine, documentLine = 0;
  const rawWords = new WeakMap<Word, WordPart[]>();
  const operandFailures = new WeakMap<Word, string>();
  let source = units(inputUnit?.end === undefined ? input : input.slice(0, inputUnit.end));
  let position = 0;
  let offset = 0;
  let offsets = source.map(unit => { const start = offset; offset += typeof input === 'string' ? unit.length : 1; return start; });
  offsets.push(offset);
  if (inputUnit?.file) {
    const file = sourceInput(input);
    if (file.binary) throw new SyntaxError('Cannot parse binary source file');
    const retained = offsets.slice(0, -1).map((offset, index) => ({ offset, unit: source[index]! }))
      .filter(({ offset }) => offset < file.end && !file.omitted.has(offset));
    source = retained.map(({ unit }) => unit);
    offsets = [...retained.map(({ offset }) => offset), file.end];
  }
  if (inputUnit?.backtick) {
    source = [...inputUnit.backtick.units]; offsets = [...inputUnit.backtick.offsets];
    if (maxSyntaxDepth !== undefined) maxSyntaxDepth -= inputUnit.backtick.depth;
  }
  if (inputUnit) {
    position = inputUnit.file ? offsets.findIndex(offset => offset >= inputUnit.offset) : offsets.indexOf(inputUnit.offset);
    if (position < 0) throw new SyntaxError('Invalid source input offset');
  }
  // Alias text has its own lexical addresses. Original source offsets remain
  // available for events; spelling walks the inserted text without losing bytes.
  const raw = new Map<number, { value: Value; next: number }>();
  for (let index = 0; index < source.length; index++) raw.set(offsets[index]!, { value: source[index]!, next: offsets[index + 1]! });
  const replacements = new Map<number, number>();
  const locations = new Map<number, number>(inputUnit?.backtick?.locations);
  const blocked = new Map<number, readonly Value[]>();
  const following = new Set<number>();
  const aliasStart = offsets.reduce((maximum, offset) => Math.max(maximum, offset), input.length) + 1;
  let address = aliasStart;
  let followAlias = false;
  let aliasBytes = 0;
  let aliases = inputUnit?.aliases ?? [];
  let printed = new Map<number, { end: number; value: Value | { script: number; operator?: "<" | ">" } }>();
  let extracting = false;
  let matchingOperand = false;
  let compoundArrays = 0, inheritedArrays = inputUnit?.backtick?.arrayDepth ?? 0;
  let operandProcesses: Set<number> | undefined;
  const literalProcesses = new Set<number>();
  let decodedOperands = 0, capturingOperand = false, prefixWord = false, operandSubstitutions = 0;
  let capturingTranslation = false;
  let requestedTranslation: Script['translation'];
  let wordDepth = 0, wordOwner = 1, expandingPrompt = inputUnit?.prompt === true;
  let capturingSubscript = false;
  function spelling(start: number, end: number, literal = false): (Value | { script: number; operator?: "<" | ">" })[] {
    const path: number[] = [];
    for (let index = start; index !== end;) {
      if (replacements.has(index)) { index = replacements.get(index)!; continue; }
      const entry = raw.get(index);
      if (!entry) break;
      path.push(index); index = entry.next;
    }
    const positions = new Map(path.map((offset, index) => [offset, index]));
    positions.set(end, path.length);
    const parts: (Value | { script: number; operator?: "<" | ">" })[] = [];
    let text: Value[] = [];
    for (let index = 0; index < path.length; index++) {
      const offset = path[index]!, replacement = printed.get(offset);
      const target = replacement === undefined ? undefined : positions.get(replacement.end);
      if (replacement && (!literal || typeof replacement.value === 'string' || Array.isArray(replacement.value)) && target !== undefined && target > index) {
        if (text.length) { parts.push(joinValues(text)); text = []; }
        parts.push(replacement.value); index = target - 1;
      } else text.push(raw.get(offset)!.value);
    }
    if (text.length) parts.push(joinValues(text));
    return parts;
  }
  function expandAlias(command: boolean): void {
    for (;;) {
      whitespace();
      if (following.delete(offsets[position]!)) followAlias = true;
      if (!command && !followAlias || !aliases.length || reference) return;
      followAlias = false;
      // Reserved words win over aliases in command position.
      if (command && ['if', 'then', 'elif', 'else', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'select', 'function', 'coproc', '[[', '!', '{', '}'].some(keyword)) return;
      let end = position;
      const name: Value[] = [];
      while (end < source.length) {
        const unit = source[end]!;
        if (typeof unit === 'string' && " \t\r\n;&|<>()".includes(unit)) break;
        if (unit === '\\' && source[end + 1] === '\n') { end += 2; continue; }
        if (typeof unit === 'string' && "'\"\\$`".includes(unit)) return;
        name.push(unit); end++;
      }
      if (end === position) return;
      const value = joinValues(name), origin = offsets[position]!;
      const parents = blocked.get(origin) ?? [];
      const alias = aliases.find(entry => equalValues(entry.name, value));
      if (!alias || parents.some(name => equalValues(name, value))) return;
      const inserted = units(alias.value);
      aliasBytes += valueBytes(alias.value).length + 1;
      if (aliasBytes > 1048576) throw new RangeError('Alias expansion byte limit exceeded');
      if (parents.length >= (maxSyntaxDepth ?? 128)) throw new RangeError('Syntax depth limit exceeded');
      const next = offsets[end]!, addresses = inserted.map(() => address++);
      if (inserted.at(-1) === ' ' || inserted.at(-1) === '\t') following.add(next);
      for (let index = 0; index < inserted.length; index++) {
        const offset = addresses[index]!;
        raw.set(offset, { value: inserted[index]!, next: addresses[index + 1] ?? next });
        locations.set(offset, locations.get(origin) ?? origin);
        blocked.set(offset, [...parents, value]);
      }
      replacements.set(origin, addresses[0] ?? next);
      source = [...source.slice(0, position), ...inserted, ...source.slice(end)];
      offsets = [...offsets.slice(0, position), ...addresses, ...offsets.slice(end)];
      command = true;
    }
  }
  function continuation(index: number): void {
    printed.set(offsets[index]!, { end: offsets[index + 2]!, value: '' });
  }
  const warnings: NonNullable<Script['warnings']> = [];
  const substitutionErrors = new WeakSet<SyntaxError>();
  let documents: { redirect: Extract<Redirection, { delimiter: Value }>; quoted: boolean; depth: number }[] = [];
  const start = scripts.length;
  let unmatchedQuote: string | undefined;
  const syntax = (message: string, quote?: string): never => {
    unmatchedQuote = quote;
    const error = inputUnit?.partial && position >= source.length ? IncompleteSource : SyntaxError;
    throw new error(`${message} at offset ${offsets?.[position] ?? position}`);
  };
  const grammar = (message: string): never => {
    unmatchedQuote = undefined;
    const error = inputUnit?.partial && position >= source.length ? IncompleteSource : GrammarError;
    throw new error(`${message} at offset ${offsets?.[position] ?? position}`);
  };
  const unsupported = (feature: string): never => { unmatchedQuote = undefined; throw new GrammarError(`Unsupported ${feature} at offset ${offsets?.[position] ?? position}`); };
  function unclosedDelimiter(reason: SyntaxError): string | undefined {
    if (unmatchedQuote !== undefined) return unmatchedQuote;
    if (reason.message.startsWith('Unclosed backtick substitution')) return '`';
    if (reason.message.startsWith('Unclosed parameter expansion')) return '}';
    if (reason.message.startsWith('Unclosed command substitution') || reason.message.startsWith('Unclosed process substitution')) return ')';
    return undefined;
  }
  function substitutionDiagnostic(reason: SyntaxError, begin: number): Value {
    if (unmatchedQuote !== undefined) return `command substitution: unexpected EOF while looking for matching \`${unmatchedQuote}'`;
    if (position >= source.length && (reason.message.startsWith('Empty compound command body') || reason.message.startsWith('Unclosed command group') ||
      reason.message.startsWith('Expected ') && !reason.message.startsWith('Expected redirection target') && !reason.message.startsWith('Expected here-document delimiter'))) return 'command substitution: syntax error: unexpected end of file';
    let end = position;
    const operator = [';;&', '<<<', '&&', '||', ';;', ';&', '|&', '<<', '>>', '<>', '>&', '<&', '((', '))'].find(operator => token(operator));
    if (operator) end += operator.length;
    else if (typeof source[position] === 'string' && ';|&<>()'.includes(source[position] as string)) end++;
    else while (end < source.length && !(typeof source[end] === 'string' && ' \t\r\n;|&<>()'.includes(source[end] as string))) end++;
    const unexpected = reason.message.startsWith('Unsupported compound command ') ? reason.message.slice('Unsupported compound command '.length, reason.message.lastIndexOf(' at offset '))
      : reason.message.startsWith('Unexpected closing brace') ? '}' : end === position ? 'newline' : joinValues(source.slice(position, end));
    let lineStart = Math.min(position, source.length), lineEnd = lineStart;
    while (lineStart > begin && source[lineStart - 1] !== '\n') lineStart--;
    while (lineEnd < source.length && source[lineEnd] !== '\n') lineEnd++;
    return joinValues(['command substitution: syntax error near unexpected token `', unexpected, "'\ncommand substitution: `", joinValues(source.slice(lineStart, lineEnd)), "'"]);
  }
  if (source.includes("\0")) syntax("NUL in source");

  function whitespace(): void {
    while (position < source.length) {
      if (following.delete(offsets[position]!)) followAlias = true;
      if (source[position] === " " || source[position] === "\t" || source[position] === "\r") position++;
      else if (source[position] === "\\" && source[position + 1] === "\n") { continuation(position); position += 2; }
      else if (source[position] === "#") {
        while (position < source.length && source[position] !== "\n") position++;
      } else break;
    }
  }

  function continued(cursor: number): number {
    while (source[cursor] === '\\' && source[cursor + 1] === '\n') { continuation(cursor); cursor += 2; }
    return cursor;
  }

  function token(value: string): number {
    let cursor = position;
    for (const character of value) {
      cursor = continued(cursor);
      if (source[cursor++] !== character) return 0;
    }
    return continued(cursor) - position;
  }

  function keyword(value: string): number {
    const width = token(value);
    const next = source[position + width];
    return width && (position + width === source.length || typeof next === 'string' && " \t\r\n;&|<>()".includes(next)) ? width : 0;
  }

  function newline(): void {
    if (source[position] === '\n') position++;
    const pending = documents;
    documents = [];
    for (const { redirect, quoted, depth } of pending) {
      const line = sourceLine(offsets[Math.max(0, position - 1)]!);
      const body: Value[] = [];
      const bodyOffsets: number[] = [];
      let closed = false;
      while (position < source.length) {
        const line: Value[] = [];
        const lineOffsets: number[] = [];
        while (position < source.length) {
          const character = source[position]!;
          if (!quoted && character === "\\" && source[position + 1] === "\n") { position += 2; continue; }
          lineOffsets.push(offsets?.[position] ?? position);
          line.push(character); position++;
          if (character === "\n") break;
          if (!quoted && character === "\\" && position < source.length) {
            lineOffsets.push(offsets?.[position] ?? position);
            line.push(source[position++]!);
          }
        }
        let tabs = 0;
        if (redirect.operator === "<<-") while (line[tabs] === "\t") tabs++;
        const end = line.at(-1) === '\n' ? line.length - 1 : line.length;
        if (equalValues(joinValues(line.slice(tabs, end)), redirect.delimiter)) {
          bodyOffsets.push(lineOffsets[0] ?? offsets?.[position] ?? position);
          closed = true; break;
        }
        for (const unit of line.slice(tabs)) body.push(unit);
        for (let index = tabs; index < lineOffsets.length; index++) bodyOffsets.push(lineOffsets[index]!);
      }
      if (!closed) {
        if (inputUnit?.partial) throw new IncompleteSource('Incomplete here-document');
        const end = offsets[position]!;
        warnings.push({ offset: end, message: joinValues([`warning: here-document at line ${line} delimited by end-of-file (wanted \``, redirect.delimiter, "')\n"]) });
        if (body.length && body.at(-1) !== '\n') { body.push('\n'); bodyOffsets.push(end); }
        bodyOffsets.push(end);
      }
      redirect.document = joinValues(body);
      redirect.offset = bodyOffsets.at(-1)!;
      redirect.line = redirect.endLine = commandLines.get(redirect.offset)?.line ?? sourceLine(redirect.offset);
      if (quoted) {
        const value = joinValues(body);
        redirect.word = { parts: [typeof value === 'string' ? { kind: 'text', value, quoted: true } : { kind: 'bytes', value, quoted: true }], assignment: null, plain: null };
      }
      else {
        const saved = { source, position, offsets, documents, documentLine };
        documentLine = redirect.line;
        source = body; position = 0; offsets = bodyOffsets; documents = [];
        try {
          redirect.word = word(depth, false, undefined, true);
          if (documents.length) syntax("Unclosed here-document");
        } finally { ({ source, position, offsets, documents, documentLine } = saved); }
      }
    }
  }

  function ansiQuote(quotedParameter = false): { value: Value; offsets: number[] } {
    const start = ++position;
    while (position < source.length && source[position] !== "'") position += source[position] === '\\' ? 2 : 1;
    if (position >= source.length) syntax('Unclosed ANSI-C quote');
    const body = source.slice(start, position++);
    const bytes: number[] = [];
    const locations: number[] = [];
    const escapes: Record<string, number> = { a: 7, b: 8, e: 27, E: 27, f: 12, n: 10, r: 13, t: 9, v: 11, '\\': 92, "'": 39, '"': 34, '?': 63 };
    for (let index = 0; index < body.length;) {
      const begin = bytes.length;
      const origin = offsets?.[start + index] ?? start + index;
      const character = body[index++]!;
      if (character !== '\\' || index === body.length) bytes.push(...valueBytes(character));
      else {
        const escape = body[index++]!;
        if (typeof escape === 'string' && Object.hasOwn(escapes, escape)) bytes.push(escapes[escape]!);
        else if (typeof escape === 'string' && '01234567'.includes(escape)) {
          let digits = escape;
          while (digits.length < 3 && typeof body[index] === 'string' && '01234567'.includes(body[index] as string)) digits += body[index++];
          bytes.push(Number.parseInt(digits, 8) & 255);
        } else if (escape === 'x' || escape === 'u' || escape === 'U') {
          let digits = '';
          const count = escape === 'x' ? 2 : escape === 'u' ? 4 : 8;
          while (digits.length < count && typeof body[index] === 'string' && '0123456789abcdefABCDEF'.includes(body[index] as string)) digits += body[index++];
          if (!digits) bytes.push(92, escape.charCodeAt(0));
          else {
            const point = Number.parseInt(digits, 16);
            if (escape === 'x') bytes.push(point);
            else {
              if (point > 0x7fffffff) bytes.push(0);
              else if ((origin >= aliasStart ? inputUnit?.aliasLocale ?? inputUnit?.byteLocale : inputUnit?.byteLocale) && point >= 128) {
                const marker = point <= 0xffff ? 'u' : 'U';
                bytes.push(...valueBytes('\\' + marker + point.toString(16).toUpperCase().padStart(marker === 'u' ? 4 : 8, '0')));
              } else if (point < 128) bytes.push(point);
              else {
                const width = point < 0x800 ? 2 : point < 0x10000 ? 3 : point < 0x200000 ? 4 : point < 0x4000000 ? 5 : 6;
                const encoded = new Array<number>(width);
                let remaining = point;
                for (let cursor = width - 1; cursor > 0; cursor--) { encoded[cursor] = 128 + remaining % 64; remaining = Math.floor(remaining / 64); }
                encoded[0] = (256 - 2 ** (8 - width)) + remaining;
                bytes.push(...encoded);
              }
            }
          }
        } else if (escape === 'c' && index < body.length) {
          const character = body[index++]!;
          if (character === '\\' && body[index] === '\\') index++;
          const control = valueBytes(character);
          control[0] = character === '?' ? 127 : control[0]! & 31;
          bytes.push(...control);
        } else bytes.push(92, ...valueBytes(escape));
      }
      while (locations.length < bytes.length) locations.push(origin);
      const nul = bytes.indexOf(0, begin);
      if (nul !== -1) {
        if (quotedParameter) syntax('NUL in double-quoted parameter word');
        bytes.length = nul; break;
      }
    }
    const value = valueFromBytes(Uint8Array.from(bytes));
    if (typeof value !== 'string') return { value, offsets: locations };
    const decodedOffsets: number[] = [];
    let byte = 0;
    for (const character of value) {
      decodedOffsets.push(locations[byte]!);
      byte += valueBytes(character).length;
    }
    return { value, offsets: decodedOffsets };
  }

  function localeQuote(depth: number): { begin: number; value: Value; literal: boolean } {
    const begin = offsets[position]!, body = continued(position + 1) + 1;
    position = body - 1;
    const saved = { source, offsets, printed, documents, capturingTranslation, enclosingLine, enclosingCallLine, enclosingPhysicalLine, address }, count = scripts.length;
    let end: number, message: Value;
    capturingTranslation = true; printed = new Map(printed); documents = [...documents]; position++;
    try {
      word(depth + 1, false, undefined, false, false, undefined, new Set(), false, undefined, undefined, 'capture');
      end = saved.offsets.indexOf(offsets[position]!, body);
      if (end < body) syntax('Invalid locale quote extent');
      const content = saved.source.slice(body, end - 1).filter((part, index, parts) => !(part === '\\' && parts[index + 1] === '\n' || part === '\n' && parts[index - 1] === '\\'));
      message = joinValues(content);
    } finally {
      ({ source, offsets, printed, documents, capturingTranslation, enclosingLine, enclosingCallLine, enclosingPhysicalLine, address } = saved);
      scripts.length = count;
    }
    position = end!;
    const selected = begin < aliasStart ? inputUnit?.backtick?.translation ?? inputUnit?.translation : inputUnit?.translation;
    const receipt = capturingTranslation ? undefined : selected?.values.find(entry => equalValues(entry.message, message!));
    if (!capturingTranslation && !receipt) {
      requestedTranslation ??= { message: message!, offset: locations.get(begin) ?? begin };
    }
    return { begin, value: receipt?.value ?? message!, literal: !capturingTranslation && selected?.literal === true };
  }

  function delimiter(translated = false): { value: Value; quoted: boolean } {
    const pieces: Value[] = [];
    let quoted = false;
    let quote: "'" | '"' | undefined = translated ? '"' : undefined;
    const start = position;
    while (position < source.length) {
      const character = source[position]!;
      if (quote === "'") {
        position++;
        if (character === "'") quote = undefined;
        else pieces.push(character);
      } else if (character === '"') { quote = quote === '"' ? undefined : '"'; quoted = true; position++; }
      else if (quote === undefined && character === "'") { quote = "'"; quoted = true; position++; }
      else if (character === "\\") {
        const next = source[position + 1];
        if (next === undefined) syntax("Trailing delimiter escape");
        if (quote === '"' && next !== "$" && next !== "`" && next !== '"' && next !== "\\" && next !== "\n") { pieces.push('\\'); position++; }
        else { position += 2; if (next !== "\n") { pieces.push(next!); quoted = true; } }
      } else if (quote === undefined && (character === "`" || token('$(') || token('${'))) {
        const opening = character === '`' ? '`' : token('$(') ? '$(' : '${';
        const closings = [opening === '`' ? '`' : opening === '$(' ? ')' : '}'];
        pieces.push(opening);
        position += opening === '`' ? 1 : token(opening);
        let nestedQuote: string | undefined;
        while (position < source.length && closings.length) {
          const next = source[position++]!;
          if (next === "\\" && nestedQuote !== "'") {
            if (source[position] === '\n') { position++; continue; }
            pieces.push(next);
            if (position < source.length) pieces.push(source[position++]!);
            continue;
          }
          pieces.push(next);
          if (nestedQuote !== undefined) { if (next === nestedQuote) nestedQuote = undefined; continue; }
          if (next === closings.at(-1)) { closings.pop(); continue; }
          if (next === "'" || next === '"' || next === "`") nestedQuote = next;
          else if (next === "(") closings.push(")");
          else if (next === "{") closings.push("}");
        }
        if (closings.length) syntax("Unclosed delimiter substitution");
      } else if (quote === undefined && token('$"')) {
        const { begin, value, literal } = localeQuote(0);
        if (requestedTranslation) throw requestedTranslation;
        if (literal) pieces.push(value);
        else {
          const saved = { source, offsets, position };
          source = [...units(value), '"']; offsets = source.map(() => begin); offsets.push(begin); position = 0;
          try { pieces.push(delimiter(true).value); }
          finally { ({ source, offsets, position } = saved); }
        }
        quoted = true;
        printed.set(begin, { end: offsets[position]!, value: literal ? quoteLiteral(value) : joinValues(['"', value, '"']) });
      } else if (quote === undefined && token("$'")) {
        const begin = offsets[position]!;
        position = continued(position + 1);
        const value = ansiQuote().value;
        pieces.push(value); quoted = true;
        printed.set(begin, { end: offsets[position]!, value: quoteLiteral(value) });
      } else {
        if (!translated && quote === undefined && typeof character === 'string' && " \t\r\n;&|<>()".includes(character)) break;
        pieces.push(character); position++;
      }
    }
    if (!translated && quote !== undefined) syntax("Unclosed delimiter quote");
    if (position === start) grammar("Expected here-document delimiter");
    return { value: joinValues(pieces), quoted };
  }

  function controlEscapes(count: number): string {
    inputUnit?.work?.(count);
    return '\x01'.repeat(count);
  }

  function word(depth: number, caseWord = false, parameterQuote?: boolean | "replacement-pattern", here = false, arithmetic: false | 'expression' | 'clause' | 'offset' | 'length' = false, context?: 'double' | 'here' | 'conditional-pattern' | 'conditional-regex' | 'subscript' | 'descriptor', decodedContinuations = new Set<number>(), expandedReference = false, strip?: Set<number>, operandEnd?: number, quotedUnit?: 'capture' | 'translation'): Word {
    const original = { source, offsets, position, documents, address, enclosingLine, enclosingCallLine, enclosingPhysicalLine }, scriptCount = scripts.length;
    wordDepth++;
    try {
    if (maxSyntaxDepth !== undefined && depth > maxSyntaxDepth) throw new RangeError("Syntax depth limit exceeded");
    if (parameterQuote === true && context === 'double' && !expandedReference && !extracting && !matchingOperand && operandProcesses === undefined) {
      // Match the source operand with shell quoting before expanding its text.
      // Single quotes protect delimiters here, but remain literal during the
      // later quoted expansion. Only lexically parsed process bodies normalize.
      const saved = { source, offsets, position, printed, documents, address, enclosingLine, enclosingCallLine, enclosingPhysicalLine };
      const count = scripts.length, warningCount = warnings.length, decoded = decodedOperands, processes = new Set<number>();
      let matched = saved;
      let lexical: Word;
      let end = position;
      matchingOperand = true; printed = new Map(); documents = [...documents];
      try {
        lexical = word(depth, caseWord, false, here, arithmetic, context, decodedContinuations, false, undefined, operandEnd);
        if (!capturingOperand && operandEnd === undefined && source[position] !== '}' && decodedOperands !== decoded) throw new OperandParseError(wordOwner);
        if (!capturingOperand && operandEnd === undefined && decodedOperands !== decoded) {
          const expanded = { source, offsets, position, printed };
          source = saved.source; offsets = saved.offsets; position = saved.position; printed = new Map(); capturingOperand = true;
          try {
            word(depth, caseWord, false, here, arithmetic, context, decodedContinuations);
            if (saved.offsets.indexOf(expanded.offsets[expanded.position]!) > saved.offsets.indexOf(offsets[position]!)) throw new OperandParseError(wordOwner);
          } finally { ({ source, offsets, position, printed } = expanded); capturingOperand = false; }
        }
        end = position;
        for (const [offset, entry] of printed) if (typeof entry.value === 'object' && !Array.isArray(entry.value) && entry.value.operator) processes.add(offset);
        matched = { ...saved, source, offsets };
      } catch (reason) {
        if (!capturingOperand && reason instanceof SyntaxError && decodedOperands !== decoded) {
          const delimiter = unclosedDelimiter(reason);
          if (delimiter !== undefined) throw new OperandParseError(wordOwner, substitutionErrors.has(reason) ? delimiter : null, delimiter);
        }
        throw reason;
      } finally {
        for (const [offset, entry] of printed) if (typeof entry.value === 'string' || Array.isArray(entry.value)) saved.printed.set(offset, entry);
        ({ source, offsets, position, printed, documents, address, enclosingLine, enclosingCallLine, enclosingPhysicalLine } = saved);
        scripts.length = count; warnings.length = warningCount; matchingOperand = false;
      }
      source = matched.source; offsets = matched.offsets;
      if (end < position) syntax('Invalid parameter operand extent');
      if (capturingOperand) { position = end; return lexical; }
      source = source.slice(position, end); offsets = offsets.slice(position, end + 1); position = 0;
      operandProcesses = processes;
      try { return word(depth, caseWord, true, here, arithmetic, context, decodedContinuations, false, undefined, source.length); }
      finally { source = matched.source; offsets = matched.offsets; position = end; operandProcesses = undefined; }
    }
    if (expandedReference && parameterQuote === true && context === 'double' && !extracting && operandEnd === undefined) {
      // First locate the operand using its original quoting. Only quotes in
      // this operand are removed; existing nested expansions keep their syntax.
      const saved = { source, position, offsets, printed, documents }, count = scripts.length;
      const remove = new Set<number>();
      let end = -1;
      extracting = true; printed = new Map(); documents = [...documents];
      try {
        word(depth, caseWord, parameterQuote, here, arithmetic, context, new Set(decodedContinuations), expandedReference, remove);
        end = saved.offsets.indexOf(offsets[position]!, saved.position);
      } finally {
        ({ source, position, offsets, printed, documents } = saved);
        scripts.length = count; extracting = false;
      }
      if (end < position) syntax('Invalid parameter operand extent');
      const body = source.slice(position, end), locations = offsets.slice(position, end);
      source = body.filter((_, index) => !remove.has(locations[index]!));
      offsets = [...locations.filter(location => !remove.has(location)), saved.offsets[end]!]; position = 0;
      try { return word(depth, caseWord, parameterQuote, here, arithmetic, context, decodedContinuations, expandedReference, undefined, source.length); }
      finally { source = saved.source; offsets = saved.offsets; position = end; }
    }
    if (here) context = 'here';
    const start = position;
    const parts: WordPart[] = [];
    const lastSubscriptClose = operandEnd === undefined ? -1 : source.lastIndexOf(']', operandEnd - 1);
    const literalArithmetic = arithmetic && operandEnd !== undefined && !source.slice(start, operandEnd).some(unit => typeof unit === 'string' && '$`\x01~'.includes(unit));
    if (literalArithmetic) position = operandEnd!;
    let quote: "'" | '"' | undefined = quotedUnit ? '"' : undefined;
    let quotedContent = false;
    let parameterSingleQuote = false;
    let plain = true;
    let parentheses = 0;
    let indexQuote = false;
    let patternParentheses = 0;
    let brackets = 0;
    let conditionals = 0;
    // Decoded ANSI-C text is already tokenized: removing its newline must not
    // join expansion tokens. Nested command/arithmetic parsers start fresh.
    function advance(cursor: number): number {
      while (source[cursor] === '\\' && source[cursor + 1] === '\n' && !decodedContinuations.has(offsets?.[cursor] ?? cursor)) { continuation(cursor); cursor += 2; }
      return cursor;
    }
    function text(value: Value, quoted: boolean): void {
      if (quote === '"') quotedContent = true;
      const last = parts.at(-1);
      if (typeof value !== 'string') {
        plain = false;
        if (last?.kind === 'bytes' && last.quoted === quoted) for (const byte of value) last.value.push(byte);
        else parts.push({ kind: 'bytes', value: [...value], quoted });
        return;
      }
      if (last?.kind === "text" && last.quoted === quoted) last.value += value;
      else parts.push({ kind: "text", value, quoted });
    }
    function unclosedParameter(message: string, operands: Word[]): void {
      if (!expandingPrompt && !here && operandProcesses === undefined) syntax(message);
      const pending = [...operands], warnings: Value[] = [];
      while (pending.length) for (const part of pending.pop()!.parts) {
        if (part.kind === 'substitution' && part.warning) warnings.push(part.warning, '\n');
        if (part.kind === 'parameter' || part.kind === 'arithmetic' || part.kind === 'arithmetic-subscript') pending.push(part.word);
      }
      parts.push({ kind: 'bad-substitution', source: expandingPrompt ? input : joinValues(source.slice(start)), quoted: true,
        ...(warnings.length ? { diagnostic: joinValues([...warnings, input, ': bad substitution']) } : operandProcesses !== undefined ? { diagnostic: joinValues(["bad substitution: no closing `}' in ", joinValues(source.slice(start))]) } : {}) });
      position = source.length;
    }
    function badParameter(begin: number): void {
      const quoted = here || quote !== undefined || parameterQuote === true;
      word(depth + 1, caseWord, quoted, false, false, quoted ? 'double' : undefined, decodedContinuations, expandedReference);
      if (source[position] !== '}' && operandEnd === undefined && !expandingPrompt) syntax('Unclosed parameter expansion');
      if (source[position] === '}') position++;
      parts.push({ kind: 'bad-substitution', source: expandingPrompt ? input : joinValues(source.slice(begin, position)), quoted });
      if (quote === '"') quotedContent = true;
    }
    while (position < (operandEnd ?? source.length)) {
      const character = source[position]!;
      if (parameterQuote === true && !here && !arithmetic && quote === undefined && character === "'") parameterSingleQuote = !parameterSingleQuote;
      if (arithmetic && quote === undefined) {
        if (operandEnd !== undefined && character === "'") indexQuote = !indexQuote;
        if (character === '[' && !indexQuote && (operandEnd === undefined || position < lastSubscriptClose)) {
          text('[', false); position++;
          if (source[position] === ']') { text(']', false); position++; continue; }
          const subscript = word(depth + 1, true, undefined, false, false, 'subscript', decodedContinuations, expandedReference);
          if (source[position] !== ']') syntax('Unclosed arithmetic array subscript');
          position++;
          parts.push({ kind: 'arithmetic-subscript', word: subscript }); text(']', false); plain = false;
          continue;
        }
        if ((arithmetic === 'offset' || arithmetic === 'length') && character === '}') break;
        if (arithmetic === 'offset' && parentheses === 0) {
          if (character === ':' && conditionals === 0) break;
          if (character === '?') conditionals++;
          else if (character === ':') conditionals--;
        }
        if (arithmetic === 'clause' && character === ';' && parentheses === 0) break;
        if (character === ')' && parentheses === 0 && arithmetic !== 'offset' && arithmetic !== 'length' && operandEnd === undefined) break;
        if (character === '(') parentheses++;
        else if (character === ')' && parentheses > 0) parentheses--;
      }
      if (quote === "'") {
        position++;
        if (character === "'") quote = undefined;
        else text(character, true);
        continue;
      }
      if (!here && character === '"') {
        strip?.add(offsets[position]!);
        position++;
        plain = false;
        if (quote === '"') { if (!quotedContent) text("", true); quote = undefined; if (quotedUnit === 'capture') break; }
        else { quote = '"'; quotedContent = false; }
        continue;
      }
      if (!here && !arithmetic && quote === undefined && parameterQuote !== true && character === "'") {
        position++;
        plain = false;
        quote = "'";
        text("", true);
        continue;
      }
      if (character === "\\") {
        const next = source[position + 1];
        if (next === undefined) {
          text('\\', true); position++; continue;
        }
        if (quote === '"' && typeof next === 'string' && !'$`"\\\n'.includes(next)) strip?.add(offsets[position]!);
        if (next !== '\n') plain = false;
        if (here || arithmetic ? next !== "$" && next !== "`" && next !== "\\" && next !== "\n" && !(arithmetic && next === '"')
          : (quote === '"') !== (parameterQuote === true) && next !== "$" && next !== "`" && next !== '"' && next !== "\\" && next !== "\n" && !(parameterQuote === true && next === "}")) {
          if (parameterQuote === true && (next === '<' || next === '>')) literalProcesses.add(offsets[position + 1]!);
          text("\\", true); position++; continue;
        }
        if (next === '\n') continuation(position);
        position += 2;
        if (next !== "\n") text(!here && !arithmetic && inheritedArrays + compoundArrays > 1 && (next === '\x01' || next === '\x7f')
          ? controlEscapes(2 ** (inheritedArrays + compoundArrays) - 2) + next : next!, true);
        continue;
      }
      if (character === "`") {
        plain = false;
        const beginLine = sourceLine(offsets[position]!), begin = position;
        position++;
        const body: Value[] = [];
        const bodyOffsets: number[] = [];
        while (position < source.length && source[position] !== '`') {
          if (source[position] === '\\') {
            const next = source[position + 1];
            if (next === '\n') { continuation(position); position += 2; continue; }
            if (next === '$' || next === '`' || next === '\\' || next === '"' && quote === '"' && parameterQuote !== true) position++;
          }
          bodyOffsets.push(offsets?.[position] ?? position);
          body.push(source[position++]!);
        }
        if (source[position] !== '`') {
          if (expandingPrompt || here) {
            parts.push({ kind: 'bad-substitution', source: expandingPrompt ? input : joinValues(source.slice(start)), quoted: true, diagnostic: joinValues(['bad substitution: no closing "`" in ', joinValues(source.slice(begin))]) });
            continue;
          }
          syntax('Unclosed backtick substitution');
        }
        bodyOffsets.push(offsets?.[position] ?? position);
        position++;
        const substitution = scripts.length;
        if (maxSyntaxDepth !== undefined && depth + 1 > maxSyntaxDepth) throw new RangeError('Syntax depth limit exceeded');
        scripts.push({ lists: [], backtick: { lineOffset: (inputUnit?.backtick?.lineOffset ?? 0) + (here ? enclosingLine - beginLine : enclosingLine - enclosingPhysicalLine), callOffset: (here ? documentLine : enclosingCallLine) - enclosingLine, units: body, offsets: bodyOffsets, depth: depth + 1 + (inputUnit?.backtick?.depth ?? 0), locations: bodyOffsets.filter(offset => locations.has(offset)).map(offset => [offset, locations.get(offset)!]) } });
        parts.push({ kind: 'substitution', script: substitution, quoted: here || quote !== undefined || parameterQuote === true, spelling: joinValues(source.slice(begin, position)) });
        if (quote === '"') quotedContent = true;
        continue;
      }
      if (!here && !arithmetic && quote === undefined && !literalProcesses.has(offsets[position]!) && (parameterQuote !== true || operandProcesses === undefined || operandProcesses.has(offsets[position]!)) && (token('<(') || token('>('))) {
        const begin = offsets[position]!, operator = character as '<' | '>';
        position += token(operator + '('); plain = false;
        const captured = { source, offsets, position, aliases, enclosingLine, enclosingCallLine, enclosingPhysicalLine, compoundArrays, inheritedArrays }; aliases = [];
        inheritedArrays += quote !== undefined || parameterQuote === true ? compoundArrays : 0; compoundArrays = 0;
        const pending = documents; documents = [];
        let body: number;
        try {
          body = script(depth + 1, [')']); if (documents.length) syntax('Unclosed here-document');
          if (source[position] !== ')') grammar('Unclosed process substitution');
        } catch (reason) { if (reason instanceof SyntaxError) substitutionErrors.add(reason); throw reason; }
        finally { documents = pending; aliases = captured.aliases; enclosingLine = captured.enclosingLine; enclosingCallLine = captured.enclosingCallLine; enclosingPhysicalLine = captured.enclosingPhysicalLine; compoundArrays = captured.compoundArrays; inheritedArrays = captured.inheritedArrays; }
        const closing = captured.offsets.indexOf(offsets[position]!, captured.position);
        if (closing >= 0) scripts[body]!.backtick = {
          ...((inheritedArrays + (quote !== undefined || parameterQuote === true ? compoundArrays : 0)) ? { arrayDepth: inheritedArrays + (quote !== undefined || parameterQuote === true ? compoundArrays : 0) } : {}),
          ...((inputUnit?.backtick?.translation ?? inputUnit?.translation) ? { translation: inputUnit?.backtick?.translation ?? inputUnit!.translation! } : {}),
          units: captured.source.slice(captured.position, closing), offsets: captured.offsets.slice(captured.position, closing + 1),
          depth: depth + 1 + (inputUnit?.backtick?.depth ?? 0), byteLocale: (begin >= aliasStart ? inputUnit?.aliasLocale ?? inputUnit?.byteLocale : inputUnit?.byteLocale) ?? false, locations: captured.offsets.slice(captured.position, closing + 1).filter(offset => locations.has(offset)).map(offset => [offset, locations.get(offset)!]),
        };
        position++;
        printed.set(begin, { end: offsets[position]!, value: { script: body, operator } });
        if (parameterQuote === true) {
          // Expand the printed body as a quoted operand without moving the
          // enclosing source's array, parameter or input-unit boundaries.
          const inserted = units(formatShell({ name: null, body, substitution: true }, scripts, () => {}));
          const next = offsets[position]!, addresses = inserted.map(() => address++);
          for (let index = 0; index < inserted.length; index++) {
            const offset = addresses[index]!;
            raw.set(offset, { value: inserted[index]!, next: addresses[index + 1] ?? next });
            locations.set(offset, locations.get(begin) ?? begin);
          }
          const saved = { source, offsets, position, operandProcesses };
          source = inserted; offsets = [...addresses, next]; position = 0;
          operandProcesses = undefined;
          text(operator + '(', true);
          try { parts.push(...word(depth + 1, caseWord, true, false, false, context, decodedContinuations, expandedReference, undefined, source.length).parts); }
          finally { ({ source, offsets, position, operandProcesses } = saved); }
          text(')', true);
          continue;
        }
        parts.push({ kind: 'process', script: body, mode: operator === '<' ? 'r' : 'w', quoted: false });
        continue;
      }
      if (character === "$") {
        plain = false;
        const dollar = position;
        position = advance(position + 1);
        if (expandedReference && quote === undefined && (source[position] === "'" || source[position] === '"')) {
          text('$', parameterQuote === true); continue;
        }
        if (context !== 'here' && quote === undefined && source[position] === '"') {
          position = dollar;
          const { begin, value: translated, literal } = localeQuote(depth);
          printed.set(begin, { end: offsets[position]!, value: literal ? quoteLiteral(translated) : joinValues(['"', translated, '"']) });
          if (literal) text(translated, true);
          else {
            const original = { source, offsets, position };
            const inserted = [...units(translated), '"'];
            const addresses = inserted.map(() => address++);
            const endAddress = address++;
            for (let index = 0; index < inserted.length; index++) {
              raw.set(addresses[index]!, { value: inserted[index]!, next: addresses[index + 1] ?? endAddress });
              locations.set(addresses[index]!, locations.get(begin) ?? begin);
            }
            source = inserted; offsets = [...addresses, endAddress]; position = 0;
            try {
              const expanded = word(depth + 1, false, undefined, false, false, undefined, new Set(), false, undefined, inserted.length, 'translation');
              parts.push(...expanded.parts);
            } catch (reason) {
              if (reason instanceof SyntaxError && reason.message.startsWith('Unclosed')) throw new TranslationParseError(translated, `command substitution: ${reason.message}`);
              throw reason;
            } finally { ({ source, offsets, position } = original); }
          }
          continue;
        }
        if (arithmetic && operandEnd !== undefined && !expandedReference && quote === undefined && source[position] === "'") {
          const decoded = ansiQuote(false), original = { source, offsets, position };
          const inserted = units(quoteLiteral(decoded.value)), addresses = inserted.map(() => address++), endAddress = address++;
          for (let index = 0; index < inserted.length; index++) {
            raw.set(addresses[index]!, { value: inserted[index]!, next: addresses[index + 1] ?? endAddress });
            locations.set(addresses[index]!, locations.get(original.offsets[dollar]!) ?? original.offsets[dollar]!);
          }
          source = inserted; offsets = [...addresses, endAddress]; position = 0;
          try { parts.push(...word(depth + 1, true, undefined, false, 'expression', undefined, new Set(), true, undefined, inserted.length).parts); }
          finally { ({ source, offsets, position } = original); }
          continue;
        }
        if (!arithmetic && context !== 'here' && quote === undefined && source[position] === "'") {
          const decoded = ansiQuote(context === 'double');
          if (context === 'double' && !capturingOperand) {
            printed.set(offsets[dollar]!, { end: offsets[position]!, value: decoded.value });
            const decodedUnits = units(decoded.value);
            decodedOperands++;
            for (let index = 0; index < decodedUnits.length; index++) {
              if (decodedUnits[index] === '\\' && decodedUnits[index + 1] === '\n') decodedContinuations.add(decoded.offsets[index]!);
              if (decodedUnits[index] === '<' || decodedUnits[index] === '>') literalProcesses.add(decoded.offsets[index]!);
            }
            if (operandEnd !== undefined) operandEnd += decodedUnits.length - (position - dollar);
            offsets ??= Array.from({ length: source.length + 1 }, (_, index) => index);
            offsets = [...offsets.slice(0, dollar), ...decoded.offsets, ...offsets.slice(position)];
            source = [...source.slice(0, dollar), ...decodedUnits, ...source.slice(position)];
            position = dollar;
          } else {
            printed.set(offsets[dollar]!, { end: offsets[position]!, value: quoteLiteral(decoded.value) });
            text(decoded.value, true);
          }
          continue;
        }
        if (source[position] === "(") {
          position = advance(position + 1);
          if (source[position] === "(") {
            const saved = { source, position, offsets };
            const scriptCount = scripts.length;
            position = advance(position + 1);
            let expression: Word;
            try { expression = word(depth + 1, false, undefined, false, 'expression', undefined, new Set(), expandedReference); }
            catch (reason) {
              if ((!expandingPrompt && !here) || !(reason instanceof SyntaxError)) throw reason;
              source = saved.source; offsets = saved.offsets; position = source.length; scripts.length = scriptCount;
              if (here && !expandingPrompt) parts.push({ kind: 'bad-substitution', source: joinValues(source.slice(dollar)), diagnostic: reason.message, quoted: true, ...(substitutionErrors.has(reason) ? { errexitStatus: 2 } : {}) });
              else text('', true);
              continue;
            }
            if (source[position] === ')' && source[advance(position + 1)] === ')') {
              position = advance(advance(position + 1) + 1);
              parts.push({ kind: 'arithmetic', word: expression, quoted: here || quote !== undefined || parameterQuote === true });
              if (quote === '"') quotedContent = true;
              continue;
            }
            if (expandingPrompt) { source = saved.source; offsets = saved.offsets; position = source.length; scripts.length = scriptCount; text('', true); continue; }
            if (position === source.length && here) {
              scripts.length = scriptCount;
              parts.push({ kind: 'bad-substitution', source: joinValues(source.slice(dollar)), quoted: true }); continue;
            }
            if (position === source.length) syntax('Unclosed arithmetic expansion');
            ({ source, position, offsets } = saved);
            scripts.length = scriptCount;
          }
          const substitutionLine = enclosingLine, substitutionCallLine = enclosingCallLine, substitutionPhysicalLine = enclosingPhysicalLine;
          // Here-documents parse their substitutions after reading the delimiter;
          // ordinary $(...) instead executes Bash's reconstructed command text.
          const documentOffset = here ? (inputUnit?.backtick?.lineOffset ?? 0) + documentLine - sourceLine(offsets[position]!) : undefined;
          const captured = { source, offsets, position, aliases, compoundArrays, inheritedArrays, printed: here ? new Map(printed) : undefined };
          inheritedArrays += quote !== undefined || parameterQuote === true ? compoundArrays : 0; compoundArrays = 0;
          aliases = [];
          const pending = documents;
          documents = [];
          let body: number, warning: Value | undefined;
          const count = scripts.length, decoded = decodedOperands, matching = matchingOperand;
          matchingOperand = true;
          operandSubstitutions++;
          try {
            body = script(depth + 1, [")"]);
            if (documents.length) syntax("Unclosed here-document");
            if (!here && !expandingPrompt && source[position] !== ')') grammar('Unclosed command substitution');
          } catch (reason) {
            if (reason instanceof OperandParseError || !capturingOperand && reason instanceof SyntaxError && decodedOperands !== decoded && unclosedDelimiter(reason) !== undefined) {
              const delimiter = reason instanceof OperandParseError ? reason.quote ?? reason.delimiter : unclosedDelimiter(reason)!;
              if (operandSubstitutions > 1 || matching) throw new OperandParseError(wordOwner, delimiter);
              source = captured.source; offsets = captured.offsets; position = captured.position; scripts.length = count;
              for (const [offset, entry] of printed) if (typeof entry.value === 'object' && !Array.isArray(entry.value) && entry.value.script >= count) printed.delete(offset);
              const capturing = capturingOperand; capturingOperand = true;
              try {
                script(depth + 1, [')']);
                if (source[position] !== ')') grammar('Unclosed command substitution');
                for (const entry of printed.values()) if (typeof entry.value === 'object' && !Array.isArray(entry.value) && entry.value.script >= count) {
                  entry.value = joinValues([entry.value.operator ?? '$', '(', formatShell({ name: null, body: entry.value.script, substitution: true }, scripts, () => {}), ')']);
                }
              } finally { capturingOperand = capturing; scripts.length = count; }
              position++;
              enclosingLine = substitutionLine; enclosingCallLine = substitutionCallLine; enclosingPhysicalLine = substitutionPhysicalLine;
              parts.push({ kind: 'bad-substitution', source: joinValues(source.slice(dollar, position)), quoted: true,
                diagnostic: `command substitution: unexpected EOF while looking for matching \`${delimiter}'` });
              continue;
            }
            if (reason instanceof SyntaxError) substitutionErrors.add(reason);
            if ((!expandingPrompt && !here && operandProcesses === undefined) || !(reason instanceof SyntaxError)) throw reason;
            warning = substitutionDiagnostic(reason, captured.position);
            scripts.length = count; body = scripts.length; scripts.push({ lists: [] });
            source = captured.source; offsets = captured.offsets; position = source.length;
          } finally { documents = pending; aliases = captured.aliases; operandSubstitutions--; matchingOperand = matching; compoundArrays = captured.compoundArrays; inheritedArrays = captured.inheritedArrays; }
          if ((here || operandProcesses !== undefined) && !expandingPrompt && (warning !== undefined || source[position] !== ')')) {
            scripts.length = count; source = captured.source; offsets = captured.offsets; position = source.length; if (captured.printed) printed = captured.printed;
            enclosingLine = substitutionLine; enclosingCallLine = substitutionCallLine; enclosingPhysicalLine = substitutionPhysicalLine;
            parts.push({ kind: 'bad-substitution', source: joinValues(source.slice(dollar)), quoted: true, ...(here ? { errexitStatus: 2 } : {}),
              diagnostic: warning ?? "command substitution: unexpected EOF while looking for matching `)'" });
            continue;
          }
          const unclosedPrompt = source[position] !== ')' && expandingPrompt;
          if (source[position] !== ')' && !unclosedPrompt) grammar('Unclosed command substitution');
          const closing = unclosedPrompt ? captured.source.length - 1 : captured.offsets.indexOf(offsets[position]!, captured.position);
          if (closing >= 0) scripts[body]!.backtick = {
            ...(warning === undefined ? {} : { prompt: true as const }),
          ...((inheritedArrays + (quote !== undefined || parameterQuote === true ? compoundArrays : 0)) ? { arrayDepth: inheritedArrays + (quote !== undefined || parameterQuote === true ? compoundArrays : 0) } : {}),
          ...((inputUnit?.backtick?.translation ?? inputUnit?.translation) ? { translation: inputUnit?.backtick?.translation ?? inputUnit!.translation! } : {}),
            units: captured.source.slice(captured.position, closing), offsets: captured.offsets.slice(captured.position, closing + 1),
            depth: depth + 1 + (inputUnit?.backtick?.depth ?? 0), byteLocale: (offsets[dollar]! >= aliasStart ? inputUnit?.aliasLocale ?? inputUnit?.byteLocale : inputUnit?.byteLocale) ?? false, locations: captured.offsets.slice(captured.position, closing + 1).filter(offset => locations.has(offset)).map(offset => [offset, locations.get(offset)!]),
          };
          if (documentOffset !== undefined && scripts[body]!.backtick) {
            const deferred = scripts[body]!.backtick!;
            deferred.lineOffset = documentOffset;
            const shift = substitutionLine - sourceLine(captured.offsets[captured.position]!);
            deferred.lines = scripts.slice(body).flatMap(script => script.lists.flatMap(list => list.commands.map(command =>
              [command.offset, command.line + shift - (inputUnit?.lineOffset ?? 0), command.endLine + documentOffset - (inputUnit?.lineOffset ?? 0), (command.callLine ?? command.line) + documentOffset - (inputUnit?.lineOffset ?? 0)] as [number, number, number, number])));
          }
          else reprint(body, substitutionCallLine, substitutionLine);
          enclosingLine = substitutionLine; enclosingCallLine = substitutionCallLine; enclosingPhysicalLine = substitutionPhysicalLine;
          position++;
          printed.set(offsets[dollar]!, { end: offsets[position]!, value: { script: body } });
          parts.push({ kind: "substitution", script: body, quoted: here || quote !== undefined || parameterQuote === true,
            ...(warning !== undefined ? { warning } : unclosedPrompt ? { warning: "command substitution: unexpected EOF while looking for matching `)'" } : {}) });
          if (quote === '"') quotedContent = true;
          continue;
        }
        if (context !== 'here' && quote === undefined && (source[position] === "'" || source[position] === '"')) unsupported("dollar quoting");
        let name = "";
        let length = false;
        let indirect = false;
        let subscript: Word | undefined, subscriptLabel: Value | undefined;
        const braced = source[position] === "{";
        if (source[position] === "{") {
          const saved = here && !expandingPrompt ? { source, offsets, printed: new Map(printed), enclosingLine, enclosingCallLine, enclosingPhysicalLine, count: scripts.length } : undefined;
          try {
            position = advance(position + 1);
            if (source[position] === '!' && source[advance(position + 1)] !== '}' && source[advance(position + 1)] !== ':' && source[advance(position + 1)] !== '-' && source[advance(position + 1)] !== '+' && source[advance(position + 1)] !== '=') {
              indirect = true;
              position = advance(position + 1);
            }
            const next = advance(position + 1), afterNext = advance(next + 1);
            const nextUnit = source[next];
            if (!indirect && source[position] === "#" && source[afterNext] === "}" && typeof nextUnit === 'string' && "+=%".includes(nextUnit)) { badParameter(dollar); continue; }
            if (!indirect && source[position] === "#" && (nextUnit !== '@' || source[afterNext] === '}') && (identifier(nextUnit ?? "") || typeof nextUnit === 'string' && ("!@*0123456789".includes(nextUnit) ||
              "#?-$".includes(nextUnit) && source[afterNext] === "}"))) {
              length = true;
              position = next;
            }
            const current = source[position];
            if (typeof current === 'string' && "!?#@*-$".includes(current)) { name = current; position = advance(position + 1); }
            else if (typeof current === 'string' && "0123456789".includes(current)) {
              while (typeof source[position] === 'string' && "0123456789".includes(source[position] as string)) { name += source[position]; position = advance(position + 1); }
            } else while (typeof source[position] === 'string' && identifier(name + source[position])) { name += source[position]; position = advance(position + 1); }
            if (!identifier(name) && !["!", "?", "#", "@", "*", "-", "$"].includes(name) &&
              !(name.length > 0 && [...name].every(character => character >= "0" && character <= "9"))) {
              badParameter(dollar); continue;
            }
            if (identifier(name) && source[position] === '[') {
              position++;
              if (source[position] === ']') { badParameter(dollar); continue; }
              const saved = { source, offsets, position, documents, address, enclosingLine, enclosingCallLine, enclosingPhysicalLine }, count = scripts.length;
              try {
                subscript = word(depth + 1, true, undefined, false, false, 'subscript', decodedContinuations, expandedReference);
                if (source[position] !== ']') syntax('Unclosed array subscript');
                subscriptLabel = joinValues([name, '[', joinValues(spelling(saved.offsets[saved.position]!, offsets[position]!).map(part => typeof part === 'object' && !Array.isArray(part)
                  ? joinValues([(part.operator ?? '$') + '(', formatShell({ name: null, body: part.script, substitution: true }, scripts, () => {}), ')']) : part)), ']']);
              } catch (reason) {
                if (!(reason instanceof SyntaxError)) throw reason;
                ({ source, offsets, position, documents, address, enclosingLine, enclosingCallLine, enclosingPhysicalLine } = saved);
                scripts.length = count;
                badParameter(dollar);
                if (!capturingSubscript && (quote !== undefined || parameterQuote === true)) throw new SubscriptParseError(joinValues(source.slice(dollar, position)), wordOwner);
                continue;
              }
              position = advance(position + 1);
            }
            const array: { subscript?: Word; label?: Value; length?: true; indices?: true } = subscript ? { subscript, label: subscriptLabel!, ...(length ? { length: true as const } : {}),
              ...(indirect && source[position] === '}' && (subscript.plain === '@' || subscript.plain === '*') ? { indices: true as const } : {}) } : {};
            if (array.indices) indirect = false;
            if (indirect && identifier(name) && (source[position] === '@' || source[position] === '*') && source[advance(position + 1)] === '}') {
              const operator = source[position] === '@' ? '@' : '*';
              position = advance(position + 1) + 1;
              parts.push({ kind: 'parameter', name, ...array, operator, colon: false, quoted: here || quote !== undefined || parameterQuote === true,
                word: { parts: [], assignment: null, plain: null } });
              if (quote === '"') quotedContent = true;
              continue;
            }
            if (source[position] !== "}") {
              if (length) { badParameter(dollar); continue; }
              if (source[position] === '@') {
                position = advance(position + 1);
                const transform = source[position];
                if (indirect && !identifier(name) && transform === '}') { badParameter(dollar); continue; }
                const valid = (transform === 'P' || transform === 'Q' || transform === 'E' || transform === 'U' || transform === 'u' || transform === 'L' || transform === 'a' || transform === 'A' || transform === 'K' || transform === 'k') && source[advance(position + 1)] === '}';
                const operand = valid ? null : word(depth + 1, caseWord, here || quote !== undefined || parameterQuote === true, false, false, quote === '"' ? 'double' : undefined, decodedContinuations, expandedReference);
                if (valid) position = advance(position + 1);
                if (source[position] !== '}') { unclosedParameter('Unclosed parameter transform', operand ? [operand] : []); continue; }
                position++;
                parts.push({ kind: 'parameter', name, ...array, ...(indirect ? { indirect: true } : {}), operator: valid ? `@${transform}` : '@invalid',
                  ...(!valid ? { invalidTransform: joinValues(source.slice(dollar, position)) } : {}), colon: false,
                  quoted: here || quote !== undefined || parameterQuote === true, word: { parts: [], assignment: null, plain: null } });
                if (quote === '"') quotedContent = true;
                continue;
              }
              const colon = source[position] === ":";
              if (colon) position = advance(position + 1);
              const first = source[position];
              if (colon && !['-', '+', '=', '?'].some(operator => operator === first)) {
                if (first === '}') { badParameter(dollar); continue; }
                const indices: WordPart[] = [{ kind: 'arithmetic', quoted: true, word: word(depth + 2, false, undefined, false, 'offset', undefined, new Set(), expandedReference) }];
                if (source[position] === ':') {
                  position++;
                  indices.push({ kind: 'arithmetic', quoted: true, word: word(depth + 2, false, undefined, false, 'length', undefined, new Set(), expandedReference) });
                }
                if (source[position] !== '}') { unclosedParameter('Unclosed substring expansion', [{ parts: indices, assignment: null, plain: null }]); continue; }
                position++;
                parts.push({ kind: 'parameter', name, ...array, ...(indirect ? { indirect: true } : {}), operator: ':', colon: true, quoted: here || quote !== undefined || parameterQuote === true,
                  word: { parts: indices, assignment: null, plain: null } });
                if (quote === '"') quotedContent = true;
                continue;
              }
              if (first === '/') {
                position = advance(position + 1);
                let operator: '/' | '//' | '/#' | '/%' = '/';
                if (source[position] === '/' || source[position] === '#' || source[position] === '%') {
                  operator = source[position] === '/' ? '//' : source[position] === '#' ? '/#' : '/%';
                  position = advance(position + 1);
                }
                const pattern = word(depth + 1, caseWord, 'replacement-pattern', false, false, context === 'here' ? 'here' : undefined, decodedContinuations, expandedReference);
                const replacementStart = pattern.parts.length;
                if (source[position] === '/') {
                  position++;
                  pattern.parts.push(...word(depth + 1, caseWord, false, false, false, context === 'here' ? 'here' : undefined, decodedContinuations, expandedReference).parts);
                }
                if (source[position] !== '}') { unclosedParameter('Unclosed parameter replacement', [pattern]); continue; }
                position++;
                parts.push({ kind: 'parameter', name, ...array, ...(indirect ? { indirect: true } : {}), operator, colon: false, quoted: here || quote !== undefined || parameterQuote === true,
                  word: { parts: pattern.parts, assignment: null, plain: null, replacementStart } });
                if (quote === '"') quotedContent = true;
                continue;
              }
              if (first !== "-" && first !== "+" && first !== "=" && first !== "?" && first !== "#" && first !== "%" && first !== "^" && first !== "," ||
                colon && (first === "#" || first === "%" || first === "^" || first === ",")) {
                badParameter(dollar); continue;
              }
              if (!indirect && name === '-' && (first === '^' || first === ',')) {
                badParameter(dollar); continue;
              }
              let operator: Extract<WordPart, { kind: "parameter" }>["operator"] = first;
              position = advance(position + 1);
              if ((operator === "#" || operator === "%" || operator === "^" || operator === ",") && source[position] === operator) { operator = operator === "#" ? "##" : operator === "%" ? "%%" : operator === "^" ? "^^" : ",,"; position = advance(position + 1); }
              const quoted = here || quote !== undefined || parameterQuote === true;
              const pattern = operator === "#" || operator === "##" || operator === "%" || operator === "%%" || operator === "^" || operator === "^^" || operator === "," || operator === ",,";
              const fallback = word(depth + 1, caseWord, operator === "?" || pattern || matchingOperand ? false : quoted, false, false,
                context === 'here' ? 'here' : !pattern && (quoted || context === 'double') ? 'double' : undefined, decodedContinuations, expandedReference);
              if (source[position] !== '}') { unclosedParameter('Unclosed parameter expansion', [fallback]); continue; }
              position++;
              parts.push({ kind: "parameter", name, ...array, ...(indirect ? { indirect: true } : {}), operator, colon, quoted, word: fallback });
              if (quote === '"') quotedContent = true;
              continue;
            }
            position++;
            if (subscript || indirect) {
              parts.push({ kind: 'parameter', name, ...array, ...(indirect ? { indirect: true as const } : {}), operator: '', colon: false, quoted: here || quote !== undefined || parameterQuote === true,
                word: { parts: [], assignment: null, plain: null } });
              if (quote === '"') quotedContent = true;
              continue;
            }
          } catch (reason) {
            if (!saved || !(reason instanceof SyntaxError)) throw reason;
            ({ source, offsets, printed, enclosingLine, enclosingCallLine, enclosingPhysicalLine } = saved);
            scripts.length = saved.count; position = source.length;
            parts.push({ kind: 'bad-substitution', source: joinValues(source.slice(dollar)), quoted: true, diagnostic: reason.message, ...(substitutionErrors.has(reason) ? { errexitStatus: 2 } : {}) });
            continue;
          }
        } else if (typeof source[position] === 'string' && "!?#@*-$0123456789".includes(source[position] as string)) { name = source[position] as string; position = advance(position + 1); }
        else {
          while (typeof source[position] === 'string' && identifier(name + source[position])) { name += source[position]; position = advance(position + 1); }
          if (!name) {
            if (typeof source[position] === 'string' && "0123456789@*#!-$".includes(source[position] as string)) unsupported("special parameter");
            text("$", here || quote !== undefined || parameterQuote === true); continue;
          }
        }
        parts.push({ kind: length ? "length" : "variable", value: name, ...(braced && !length ? { braced: true } : {}), quoted: here || quote !== undefined || parameterQuote === true });
        if (quote === '"') quotedContent = true;
        continue;
      }
      if (!here && !arithmetic && quote === undefined) {
        if (context === 'conditional-regex' && parameterQuote === undefined) {
          if (character === '(') patternParentheses++;
          else if (character === ')' && patternParentheses > 0) {
            patternParentheses--; text(character, false); position++; continue;
          }
          if (maxSyntaxDepth !== undefined && depth + patternParentheses > maxSyntaxDepth) throw new RangeError('Syntax depth limit exceeded');
          if (patternParentheses > 0 || character === '|') { text(character, false); position++; continue; }
        }
        if ((context === 'conditional-pattern' || inputUnit?.extglob && context !== 'conditional-regex' && context !== 'subscript') && parameterQuote === undefined) {
          if (typeof character === 'string' && '?*+@!'.includes(character) && source[advance(position + 1)] === '(') {
            patternParentheses++;
            if (maxSyntaxDepth !== undefined && depth + patternParentheses > maxSyntaxDepth) throw new RangeError('Syntax depth limit exceeded');
            text(character + '(', false); position = advance(position + 1) + 1; continue;
          }
          if (patternParentheses > 0) {
            if (character === '(') patternParentheses++;
            else if (character === ')') patternParentheses--;
            if (maxSyntaxDepth !== undefined && depth + patternParentheses > maxSyntaxDepth) throw new RangeError('Syntax depth limit exceeded');
            text(character, false); position++; continue;
          }
        }
        if (context === 'subscript' || context === 'descriptor') {
          if (context === 'descriptor' && typeof character === 'string' && " \t\n;&|<>()".includes(character)) break;
          if (character === ']' && brackets === 0) break;
          if (character === '[') brackets++;
          else if (character === ']') brackets--;
          if (maxSyntaxDepth !== undefined && depth + brackets > maxSyntaxDepth) throw new RangeError('Syntax depth limit exceeded');
          text(character, false); position++; continue;
        }
        if (parameterQuote !== undefined && character === "}" && operandEnd === undefined && !parameterSingleQuote || parameterQuote === 'replacement-pattern' && character === '/') break;
        if (parameterQuote === undefined && quotedUnit !== 'translation' && typeof character === 'string' && " \t\r\n;&|<>()".includes(character)) break;
      }
      // Compound-array words are tokenized again. Each enclosing quoted pass
      // retains an escape before Bash's two internal control bytes.
      const arrayDepth = inheritedArrays + (quote === '"' || parameterQuote === true ? compoundArrays : 0);
      text(!here && !arithmetic && arrayDepth && (character === '\x01' || character === '\x7f')
        ? controlEscapes(2 ** arrayDepth - 1) + character : character, here || quote !== undefined || parameterQuote === true);
      position++;
    }
    if (quote !== undefined && quotedUnit !== 'translation' && !expandingPrompt && !(operandProcesses !== undefined && operandEnd !== undefined)) syntax("Unclosed quote", quote);
    if (patternParentheses) syntax('Unclosed extended pattern');
    if (literalArithmetic || arithmetic && parts.some(part => part.kind === 'arithmetic-subscript') && !source.slice(start, position).some(unit => typeof unit === 'string' && '$`\x01~'.includes(unit))) {
      parts.length = 0;
      for (let cursor = start; cursor < position; cursor++) {
        const unit = source[cursor]!;
        if (unit === '"') continue;
        if (unit === '\\' && source[cursor + 1] === '\n') { cursor++; continue; }
        if (unit === '\\' && (source[cursor + 1] === '\\' || source[cursor + 1] === '"')) cursor++;
        text(source[cursor]!, true);
      }
    }
    if (position === start && parameterQuote === undefined && !here && !arithmetic && context !== 'descriptor') unsupported(`operator ${source[position]}`);
    if (here && parts.length === 0) text("", true);
    const first = parts[0];
    const prefix = first?.kind === 'text' && !first.quoted ? first.value : '';
    const equals = prefix.indexOf("=");
    const name = equals < 0 ? "" : prefix.slice(0, equals);
    const assignment = !here && !arithmetic && !caseWord && parameterQuote === undefined && identifier(name.endsWith('+') ? name.slice(0, -1) : name) ? name : null;
    const literal = plain ? parts.map(part => part.kind === 'text' ? part.value : '').join('') : null;
    const braces = !here && !arithmetic && parameterQuote === undefined && context !== 'subscript' && context !== 'descriptor'
      ? compileBraces(parts, maxSyntaxDepth === undefined ? undefined : maxSyntaxDepth - depth) : undefined;
    const expanded = here || arithmetic || context === 'here' ? parts : expandTildes(parts, assignment);
    const result: Word = { parts: expanded, assignment, plain: literal, ...(braces ? { braces } : {}), spelling: spelling(offsets[start]!, offsets[position]!) };
    rawWords.set(result, parts);
    return result;
    } catch (reason) {
      if (!(reason instanceof TranslationParseError || reason instanceof SubscriptParseError || reason instanceof OperandParseError) || reason instanceof OperandParseError && operandSubstitutions > 0 || wordDepth !== (reason instanceof TranslationParseError ? 1 : reason.owner)) throw reason;
      const rendered = new Map(printed), capturing = capturingTranslation, subscript = capturingSubscript, operand = capturingOperand;
      const failedProgram = reason instanceof OperandParseError ? [...scripts] : [];
      ({ source, offsets, position, documents, address, enclosingLine, enclosingCallLine, enclosingPhysicalLine } = original);
      scripts.length = scriptCount; capturingTranslation = true; capturingSubscript = true; capturingOperand = true;
      let recovered: Word;
      try { recovered = word(depth, caseWord, parameterQuote, here, arithmetic, context, decodedContinuations, expandedReference, strip, operandEnd, quotedUnit); }
      finally { capturingTranslation = capturing; capturingSubscript = subscript; capturingOperand = operand; scripts.length = scriptCount; printed = rendered; }
      const failure = reason instanceof OperandParseError
        ? joinValues(spelling(original.offsets[original.position]!, offsets[position]!).map(part => typeof part === 'object' && !Array.isArray(part)
          ? joinValues([part.operator ?? '$', '(', formatShell({ name: null, body: part.script, substitution: true }, failedProgram, () => {}), ')']) : part)).slice(prefixWord && recovered.assignment !== null ? recovered.assignment.length + 1 : 0)
        : reason.source;
      // Descriptor moves inspect the literal tail before expanding the word.
      const tail = recovered.parts.at(-1);
      const result: Word = { assignment: recovered.assignment, plain: null, spelling: spelling(original.offsets[original.position]!, offsets[position]!, true), parts: [
        ...(recovered.assignment === null ? [] : [{ kind: 'text' as const, value: recovered.assignment + '=', quoted: false }]),
        { kind: 'bad-substitution', source: failure, diagnostic: reason instanceof OperandParseError
          ? reason.quote === null ? joinValues(["bad substitution: no closing `}' in ", failure]) : `command substitution: unexpected EOF while looking for matching \`${reason.quote}'`
          : reason.message, quoted: true },
        ...(tail?.kind === 'text' || tail?.kind === 'bytes' ? [tail] : []),
      ] };
      rawWords.set(result, result.parts);
      if (reason instanceof OperandParseError) operandFailures.set(result, reason.delimiter);
      return result;
    } finally { wordDepth--; }
  }

  function lineWords(command: Command | Extract<Redirection, { document: Value }>): Word[] {
    const words = 'document' in command ? [command.word]
      : 'words' in command ? [...command.words ?? []] : command.kind === 'arithmetic-command' ? [command.expression]
      : command.kind === 'arithmetic-for' ? [...command.expressions] : [];
    if ('redirects' in command) words.push(...command.redirects.filter(redirect => !('document' in redirect)).map(redirect => redirect.word));
    return words;
  }

  // Keep lexical offsets for recovery while assigning the rendered call lines.
  function reprint(body: number, baseLine: number, expansionLine = baseLine): void {
    const lines = new Map<Command | Extract<Redirection, { document: Value }>, { line: number; endLine: number }>();
    formatShell({ name: null, body, substitution: true }, scripts, () => {}, lines);
    for (const [command, location] of lines) {
      const delta = expansionLine + location.line - 1 - command.line, words = lineWords(command);
      const callDelta = baseLine + location.line - 1 - ('callLine' in command ? command.callLine ?? command.line : command.line);
      while (words.length) {
        const word = words.pop()!;
        if (word.endLine !== undefined) word.endLine += delta;
        if (word.array) words.push(...word.array.words);
        for (const part of word.parts) {
          if (part.kind === 'substitution') {
            const deferred = scripts[part.script]!.backtick!;
            if ('document' in command || deferred.lines === undefined) {
              deferred.lineOffset = (deferred.lineOffset ?? 0) + delta;
              deferred.callOffset = (deferred.callOffset ?? 0) + callDelta - delta;
            }
          } else if (part.kind === 'parameter' || part.kind === 'arithmetic' || part.kind === 'arithmetic-subscript') {
            words.push(part.word); if (part.kind === 'parameter' && part.subscript) words.push(part.subscript);
          }
        }
      }
      command.line = expansionLine + location.line - 1;
      command.callLine = baseLine + location.line - 1;
      command.endLine = baseLine + location.endLine - 1;
    }
    if (scripts[body]!.backtick) scripts[body]!.backtick!.lines = [...lines].map(([command]) => [command.offset, command.line - (inputUnit?.lineOffset ?? 0), command.endLine - (inputUnit?.lineOffset ?? 0), (command.callLine ?? command.line) - (inputUnit?.lineOffset ?? 0)]);
  }

  function command(depth: number, timed = false): Command {
    const previousOwner = wordOwner; wordOwner = wordDepth + 1;
    try {
    whitespace();
    expandAlias(true);
    const offset = locations.get(offsets[position]!) ?? offsets[position]!;
    const line = commandLines.get(offset)?.line ?? sourceLine(offset);
    const callLine = commandLines.get(offset)?.callLine ?? line + (inputUnit?.backtick?.callOffset ?? 0);
    enclosingLine = line; enclosingCallLine = callLine; enclosingPhysicalLine = sourceLine(offset);
    const endLine = (): number => commandLines.get(offset)?.endLine ?? sourceLine(locations.get(offsets[position]!) ?? offsets[position]!) + (inputUnit?.backtick?.callOffset ?? 0);
    let negate = false;
    const redirects: Redirection[] = [];
    while (keyword('!')) {
      negate = !negate; position += keyword('!'); whitespace(); expandAlias(true);
    }
    if (timed && keyword('time')) {
      let portable = false;
      while (keyword('time') || keyword('!')) {
        if (keyword('!')) { negate = !negate; position += keyword('!'); }
        else {
          position += keyword('time'); whitespace();
          if (keyword('-p')) { portable = true; position += keyword('-p'); whitespace(); }
          if (keyword('--')) { portable = true; position += keyword('--'); }
        }
        whitespace(); expandAlias(true);
      }
      if (token('|') || token('&&')) grammar('Expected timed command');
      const empty = position === source.length || typeof source[position] === 'string' && ';\n&)'.includes(source[position] as string) ||
        ['then', 'elif', 'else', 'fi', 'do', 'done', 'esac', '}'].some(keyword);
      const child = empty ? null : pipeline(depth + 1), body = scripts.length;
      scripts.push({ lists: child ? [{ commands: [child], operators: [] }] : [] });
      return { kind: 'time', body, portable, offset, line, callLine, endLine: endLine(), negate, redirects: [] };
    }
    function redirect(): boolean {
      const combined = Boolean(token('&>'));
      let end = combined ? continued(position + 1) : position;
      let variable: Value | undefined;
      if (source[end] === '{') {
        const begin = continued(end + 1);
        let cursor = begin, name = '';
        while (typeof source[cursor] === 'string' && identifier(name + source[cursor])) { name += source[cursor]; cursor = continued(cursor + 1); }
        if (identifier(name) && source[cursor] === '[') {
          const saved = position;
          position = continued(cursor + 1);
          word(depth + 1, true, undefined, false, false, 'descriptor');
          if (source[position] !== ']') { position = saved; return false; }
          cursor = continued(position + 1); position = saved;
        }
        if (source[cursor] === '}' && identifier(name)) { variable = joinValues(source.slice(begin, cursor)); end = continued(cursor + 1); }
      }
      let descriptor = '';
      while (variable === undefined && typeof source[end] === 'string' && source[end]! >= "0" && source[end]! <= "9") { descriptor += source[end]; end = continued(end + 1); }
      const character = source[end];
      if (character !== "<" && character !== ">" || !combined && source[continued(end + 1)] === "(") return false;
      const fd = descriptor === '' ? character === "<" ? 0 : 1 : Number(descriptor);
      if (!Number.isSafeInteger(fd)) syntax("Invalid file descriptor");
      position = continued(end + 1);
      let operator: Redirection["operator"] = character, forced = false;
      if (source[position] === character) {
        if (character === "<") {
          position = continued(position + 1);
          if (source[position] === "<") { position = continued(position + 1); operator = "<<<"; }
          else {
            const strip = source[position] === "-";
            if (strip) position = continued(position + 1);
            whitespace();
            const begin = offsets[position]!;
            const target = delimiter();
            const redirect: Extract<Redirection, { delimiter: Value }> = { fd, ...(variable === undefined ? {} : { variable }), operator: strip ? "<<-" : "<<", delimiter: target.value, offset: 0, line: 0, endLine: 0, spelling: spelling(begin, offsets[position]!), document: '',
              word: { parts: [], assignment: null, plain: null } };
            redirects.push(redirect);
            documents.push({ redirect, quoted: target.quoted, depth });
            whitespace();
            return true;
          }
        } else { position = continued(position + 1); operator = ">>"; }
      } else if (!combined && source[position] === "&") { position = continued(position + 1); operator = character === "<" ? "<&" : ">&"; }
      else if (character === '<' && source[position] === '>') { position = continued(position + 1); operator = '<>'; }
      else if (!combined && character === ">" && source[position] === "|") { position = continued(position + 1); forced = true; }
      else if (source[position] === "|" || source[position] === ">") unsupported("redirection operator");
      whitespace();
      if (source[position] === undefined || typeof source[position] === 'string' && ";\n&|<>()".includes(source[position] as string) && !token("<(") && !token(">(")) grammar("Expected redirection target");
      const begin = position, duplicate = operator === '>&' || operator === '<&';
      let target: Word, move = false;
      if (duplicate && source[position] === '-') {
        position++;
        target = { parts: [{ kind: 'text', value: '-', quoted: false }], assignment: null, plain: '-',
          spelling: spelling(offsets[begin]!, offsets[position]!) };
      } else {
        target = word(depth);
        let last = position - 1;
        while (last > begin && source[last] === '\n' && source[last - 1] === '\\') last -= 2;
        if (duplicate && source[last] === '-') {
          // Bash selects a move from the source spelling, before expanding its operand.
          const parts = rawWords.get(target)!;
          const tail = parts.at(-1)!;
          if (tail.kind !== 'text' || !tail.value.endsWith('-')) throw new Error('Invalid descriptor move operand');
          tail.value = tail.value.slice(0, -1);
          if (!tail.value && !tail.quoted) parts.pop();
          target.parts = expandTildes(parts, target.assignment);
          if (target.plain !== null) target.plain = target.plain.slice(0, -1);
          const braces = compileBraces(parts, maxSyntaxDepth === undefined ? undefined : maxSyntaxDepth - depth);
          if (braces) target.braces = braces; else delete target.braces;
          move = true;
        }
      }
      if (operator === "<<<") target.parts.push({ kind: "text", value: "\n", quoted: true });
      redirects.push({ fd, ...(variable === undefined ? {} : { variable }), operator, word: target, ...(move ? { move: true } : {}), ...(combined ? { operatorSpelling: '&' + operator } : forced ? { operatorSpelling: '>|' } : {}) });
      if (combined) redirects.push({ fd: 2, operator: '>&', operatorSpelling: '', word: {
        parts: [{ kind: 'text', value: '1', quoted: false }], assignment: null, plain: '1',
      } });
      whitespace();
      return true;
    }
    function finish(value: CommandBody & { offset: number; negate: boolean }): Command {
      enclosingLine = enclosingPhysicalLine = sourceLine(locations.get(offsets[position]!) ?? offsets[position]!);
      enclosingCallLine = enclosingLine + (inputUnit?.backtick?.callOffset ?? 0);
      while (redirect()) { /* Trailing redirects belong to this compound command. */ }
      return { ...value, line, callLine, endLine: endLine(), redirects };
    }
    function definition(word: Word, start: number, end: number, parentheses: boolean): Command {
      let name = joinValues(spelling(start, end, true) as Value[]);
      if (parentheses && word.assignment !== null) grammar("Assignment before function body");
      const parts = rawWords.get(word)!;
      const invalidName = parts.some(part => part.kind !== 'text' && part.kind !== 'bytes' || 'quoted' in part && part.quoted) || indexValue(name, '$') >= 0;
      if (!invalidName) name = joinValues(parts.flatMap(part => part.kind === 'text' || part.kind === 'bytes' ? [part.value] : []));
      if (redirects.length) grammar('Redirection before function body');
      if (source[position] === "(") {
        const opening = position;
        position++; whitespace();
        if (source[position] === ")") { position++; whitespace(); }
        else if (parentheses) grammar("Expected closing function parenthesis");
        else position = opening;
      }
      while (source[position] === "\n") { newline(); whitespace(); }
      if (position === source.length) grammar('Expected function body');
      if (source[position] !== '(' && !['{', 'if', 'for', 'while', 'until', 'case', 'select', '[['].some(keyword)) unsupported("function body");
      const scope = command(depth);
      let body: number;
      if (scope.kind === 'group' && !scope.redirects.length) body = scope.body;
      else {
        body = scripts.length;
        scripts.push({ lists: [{ commands: [scope], operators: [] }] });
      }
      scripts[body]!.functionBody = scope;
      return { kind: "function", name, invalidName, body, offset, line, callLine, endLine: endLine(), negate, redirects: [] };
    }
    if (keyword('coproc')) {
      position += keyword('coproc'); whitespace();
      while (source[position] === '\n') { newline(); whitespace(); }
      if (position === source.length || keyword('!')) grammar('Expected coprocess command');
      const words: Word[] = [];
      const compound = (): boolean => source[position] === '(' || ['{', 'if', 'for', 'while', 'until', 'case', 'select', '[['].some(keyword);
      if (!compound()) {
        const start = position, length = scripts.length, previous = printed;
        printed = new Map(printed);
        const name = word(depth + 1); whitespace();
        if (compound()) words.push(name);
        else { position = start; scripts.length = length; printed = previous; }
      }
      const child = command(depth + 1), body = scripts.length;
      scripts.push({ lists: [{ commands: [child], operators: [] }] });
      return { kind: 'coproc', words, body, offset, line, callLine, endLine: endLine(), negate, redirects: [] };
    }
    if (keyword('[[')) {
      position += keyword('[[');
      const words: Word[] = [], nodes: ConditionalNode[] = [];
      const unary = ['-a', '-e', '-b', '-c', '-d', '-f', '-g', '-h', '-L', '-k', '-p', '-r', '-s', '-t', '-u', '-w', '-x', '-G', '-O', '-N', '-S', '-n', '-z', '-v', '-R', '-o'];
      const binary = ['=', '==', '!=', '=~', '<', '>', '-eq', '-ne', '-lt', '-le', '-gt', '-ge', '-ef', '-nt', '-ot'];
      const spaces = (): void => { whitespace(); while (source[position] === '\n') { position++; whitespace(); } };
      const operand = (pattern?: 'pattern' | 'regex'): number => {
        spaces();
        if (keyword(']]') || token('&&') || token('||') || source[position] === ')' || position === source.length) grammar('Expected conditional operand');
        const index = words.length; words.push(word(depth + 1, true, undefined, false, false, pattern === 'regex' ? 'conditional-regex' : pattern === 'pattern' ? 'conditional-pattern' : undefined)); spaces(); return index;
      };
      const expression = (minimum: number, nesting: number): number => {
        if (maxSyntaxDepth !== undefined && nesting > maxSyntaxDepth) throw new RangeError('Syntax depth limit exceeded');
        spaces();
        let left: number;
        if (keyword('!')) {
          position += keyword('!');
          const child = expression(3, nesting + 1);
          left = nodes.push({ kind: 'not', operand: child }) - 1;
        } else if (source[position] === '(') {
          position++; left = expression(1, nesting + 1); spaces();
          if (source[position] !== ')') grammar('Expected closing conditional parenthesis');
          position++;
          nodes[left]!.parentheses = (nodes[left]!.parentheses ?? 0) + 1;
        } else {
          const first = operand();
          const name = words[first]!.plain;
          if (name !== null && unary.includes(name)) {
            words.pop(); const argument = operand();
            left = nodes.push({ kind: 'test', operator: name, words: [argument] }) - 1;
          } else {
            let operator: string | undefined;
            if (source[position] === '<' || source[position] === '>') { operator = source[position] as string; position++; spaces(); }
            else {
              for (const candidate of binary) if (keyword(candidate)) { operator = candidate; position += keyword(candidate); spaces(); break; }
            }
            left = nodes.push({ kind: 'test', operator: operator ?? '-n', words: operator ? [first, operand(operator === '=~' ? 'regex' : ['=', '==', '!='].includes(operator) ? 'pattern' : undefined)] : [first] }) - 1;
          }
        }
        spaces();
        for (;;) {
          const operator = token('&&') ? 'and' : token('||') ? 'or' : null;
          const priority = operator === 'and' ? 2 : operator === 'or' ? 1 : 0;
          if (operator === null || priority < minimum) break;
          position += token(operator === 'and' ? '&&' : '||');
          const right = expression(priority + 1, nesting + 1);
          left = nodes.push({ kind: operator, left, right }) - 1;
          spaces();
        }
        return left;
      };
      const root = expression(1, depth + 1); spaces();
      if (!keyword(']]')) grammar('Expected closing conditional command');
      position += keyword(']]'); whitespace();
      return finish({ kind: 'conditional', words, nodes, root, offset, negate });
    }
    if (keyword("function")) {
      position += keyword('function'); whitespace();
      const start = offsets[position]!, value = word(depth);
      const end = offsets[position]!;
      whitespace();
      return definition(value, start, end, false);
    }
    if (source[position] === "(") {
      if (token('((')) {
        const saved = { source, position, offsets, printed, documents, enclosingLine, enclosingCallLine, enclosingPhysicalLine, followAlias };
        const count = scripts.length, pending = new Set(following);
        printed = new Map(printed); documents = [...documents];
        let expression: Word | undefined;
        try {
          position += token('((');
          expression = word(depth + 1, false, undefined, false, 'expression');
        } catch (reason) {
          if (!(reason instanceof SyntaxError)) throw reason;
        }
        if (expression && token('))')) {
          position += token('))'); whitespace();
          return finish({ kind: 'arithmetic-command', expression, offset, negate });
        }
        // Without the arithmetic closing token, the two opening parentheses
        // belong to nested subshell commands. Discard speculative expansions.
        ({ source, position, offsets, printed, documents, enclosingLine, enclosingCallLine, enclosingPhysicalLine, followAlias } = saved);
        scripts.length = count; following.clear(); for (const address of pending) following.add(address);
      }
      position++;
      const body = script(depth + 1, [")"]);
      if (!scripts[body]!.lists.length) grammar("Empty subshell body");
      if (source[position] !== ")") grammar("Unclosed subshell");
      position++; whitespace();
      return finish({ kind: "subshell", body, offset, negate });
    }
    if (keyword('{')) {
      position += keyword('{');
      const body = script(depth + 1, ["}"]);
      if (source[position] !== "}") grammar("Unclosed command group");
      position++;
      whitespace();
      return finish({ kind: "group", body, offset, negate });
    }
    if (keyword("for") || keyword("select")) {
      const kind = keyword("for") ? "for" : "select";
      position += keyword(kind);
      whitespace();
      if (kind === 'for' && token('((')) {
        position += token('((');
        const expressions: Word[] = [];
        for (let index = 0; index < 3; index++) {
          expressions.push(word(depth + 1, false, undefined, false, 'clause'));
          if (index < 2) {
            if (source[position] !== ';') syntax('Expected arithmetic for separator');
            position++;
          }
        }
        if (!token('))')) syntax('Expected closing arithmetic for parentheses');
        position += token('))'); whitespace();
        if (source[position] === ';') { position++; whitespace(); }
        while (source[position] === '\n') { newline(); whitespace(); }
        const braces = keyword('{');
        if (!braces && !keyword('do')) grammar('Expected arithmetic for body');
        position += braces || keyword('do');
        const closing = braces ? '}' : 'done';
        const body = script(depth + 1, [closing]);
        if (!scripts[body]!.lists.length) grammar('Empty arithmetic for body');
        if (!keyword(closing)) grammar(`Expected ${closing}`);
        position += keyword(closing); whitespace();
        return finish({ kind: 'arithmetic-for', expressions, body, offset, negate });
      }
      const begin = offsets[position]!, variable = word(depth);
      const name = variable.plain ?? joinValues(spelling(begin, offsets[position]!).map(part => typeof part === 'object' && !Array.isArray(part)
        ? joinValues([(part.operator ?? '$') + '(', formatShell({ name: null, body: part.script, substitution: true }, scripts, () => {}), ')']) : part));
      whitespace();
      while (source[position] === "\n") { newline(); whitespace(); }
      let words: Word[] | null = null;
      if (keyword("in")) {
        position += keyword('in');
        whitespace();
        words = [];
        while (position < source.length && source[position] !== ";" && source[position] !== "\n") {
          words.push(word(depth)); whitespace();
        }
      }
      if (words !== null || !keyword("do")) {
        if (source[position] !== ";" && source[position] !== "\n") grammar(`Expected ${kind}-loop separator`);
        if (source[position] === "\n") newline(); else position++;
      }
      whitespace();
      while (source[position] === "\n") { newline(); whitespace(); }
      if (!keyword("do")) grammar("Expected do");
      position += keyword('do');
      const body = script(depth + 1, ["done"]);
      if (!keyword("done")) grammar("Expected done");
      position += keyword('done');
      whitespace();
      return finish({ kind, name: name!, words, body, offset, negate });
    }
    if (keyword("case")) {
      position += keyword('case');
      whitespace();
      const words = [word(depth, true)];
      whitespace();
      while (source[position] === "\n") { newline(); whitespace(); }
      if (!keyword("in")) grammar("Expected case in");
      position += keyword('in');
      whitespace();
      while (source[position] === "\n") { newline(); whitespace(); }
      const clauses: { patterns: number[]; body: number; ending: ";;" | ";&" | ";;&" }[] = [];
      while (position < source.length && !keyword("esac")) {
        if (source[position] === "(") { position++; whitespace(); }
        const patterns: number[] = [];
        while (true) {
          patterns.push(words.length);
          words.push(word(depth, true));
          whitespace();
          if (source[position] !== "|") break;
          position++; whitespace();
          while (source[position] === "\n") { newline(); whitespace(); }
        }
        if (source[position] !== ")") grammar("Expected case pattern closing parenthesis");
        position++;
        const body = script(depth + 1, [";;", ";&", ";;&", "esac"]);
        const ending = token(';;&') ? ";;&" : token(';&') ? ";&" : ";;";
        clauses.push({ patterns, body, ending });
        if (keyword("esac")) break;
        if (!token(ending)) grammar("Expected case clause terminator");
        position += token(ending);
        whitespace();
        while (source[position] === "\n") { newline(); whitespace(); }
      }
      if (!keyword("esac")) grammar("Expected esac");
      position += keyword('esac'); whitespace();
      return finish({ kind: "case", words, clauses, offset, negate });
    }
    if (keyword("if")) {
      position += keyword('if');
      const branches: { condition: number; body: number }[] = [];
      let otherwise: number | null = null;
      while (true) {
        const condition = script(depth + 1, ["then"]);
        if (!keyword("then")) grammar("Expected then");
        position += keyword('then');
        const body = script(depth + 1, ["elif", "else", "fi"]);
        branches.push({ condition, body });
        if (!keyword("elif")) break;
        position += keyword('elif');
      }
      if (keyword("else")) {
        position += keyword('else');
        otherwise = script(depth + 1, ["fi"]);
      }
      if (!keyword("fi")) grammar("Expected fi");
      position += keyword('fi');
      whitespace();
      return finish({ kind: "if", branches, otherwise, offset, negate });
    }
    if (keyword("while") || keyword("until")) {
      const kind = keyword("while") ? "while" : "until";
      position += keyword(kind);
      const condition = script(depth + 1, ["do"]);
      if (!keyword("do")) grammar("Expected do");
      position += keyword('do');
      const body = script(depth + 1, ["done"]);
      if (!keyword("done")) grammar("Expected done");
      position += keyword('done');
      whitespace();
      return finish({ kind, condition, body, offset, negate });
    }
    const words: Word[] = [];
    let functionStart = 0, functionEnd = 0;
    let simpleLine = line;
    let assigning = true, declaration = false;
    while (position < source.length && (!(typeof source[position] === 'string' && ";\n&|()".includes(source[position] as string)) || token('&>'))) {
      expandAlias(assigning);
      if (position === source.length || typeof source[position] === 'string' && ";\n&|()".includes(source[position] as string) && !token('&>')) break;
      if (!redirect()) {
        if (assigning || declaration) {
          const start = position;
          let cursor = position, name = '';
          while (typeof source[cursor] === 'string' && identifier(name + source[cursor])) { name += source[cursor]; cursor = continued(cursor + 1); }
          let closing = cursor;
          if (name && source[cursor] === '[') {
            const stack = [']']; let quote: string | undefined;
            closing++;
            while (closing < source.length && stack.length) {
              const character = source[closing++]!;
              if (character === '\\' && quote !== "'") { closing++; continue; }
              if (quote !== undefined) { if (character === quote) quote = undefined; continue; }
              if (character === "'" || character === '"') quote = character;
              else if (character === stack.at(-1)) stack.pop();
              else if (character === '(') stack.push(')');
              else if (character === '{') stack.push('}');
              else if (character === '[' && stack.at(-1) === ']') stack.push(']');
            }
            if (stack.length) closing = cursor;
          }
          if (reference && depth === 0 && source[cursor] === '[' && source.at(-2) === ']' && source.at(-1) === '=') closing = source.length - 1;
          closing = continued(closing);
          const append = source[closing] === '+';
          const equals = append ? continued(closing + 1) : closing;
          const after = continued(equals + 1);
          if (name && source[equals] === '=' && (source[cursor] === '[' && closing !== cursor || source[after] === '(')) {
            const children: Word[] = [], elements: NonNullable<Word['array']>['elements'] = [];
            const spans: { start: number; end: number; index: number }[] = [];
            position = cursor;
            const subscript = (): number => {
              position++;
              const index = children.length, start = position;
              if (reference && depth === 0 && source[position] === ']') syntax('Empty array subscript');
              if (inputUnit?.literal && depth === 0) {
                while (position < source.length && source[position] !== ']') position++;
                const value = joinValues(source.slice(start, position));
                children.push({ parts: [typeof value === 'string' ? { kind: 'text', value, quoted: true } : { kind: 'bytes', value, quoted: true }], assignment: null, plain: null });
              } else children.push(source[position] === ']' ? { parts: [], assignment: null, plain: '' }
                : inputUnit?.indexed && depth === 0
                  ? word(depth + 1, true, undefined, false, 'expression', undefined, new Set(), reference, undefined, closing - 1)
                  : word(depth + 1, true, undefined, false, false, 'subscript', new Set(), reference && depth === 0));
              if (source[position] !== ']') syntax('Unclosed array subscript');
              spans.push({ start, end: position, index }); position++; return index;
            };
            const first = source[cursor] === '[' ? subscript() : null;
            if (reference && depth === 0 && first !== null && position !== closing) syntax('Invalid array reference');
            const label = joinValues(source.slice(start, equals));
            position = after;
            const compound = source[position] === '(';
            const value = (): number => {
              const index = children.length, start = position;
              children.push(position === source.length || typeof source[position] === 'string' && ' \t\r\n;|&)'.includes(source[position] as string)
                ? { parts: [{ kind: 'text', value: '', quoted: true }], assignment: null, plain: null }
                : word(depth + 1, true));
              spans.push({ start, end: position, index }); return index;
            };
            if (!compound) elements.push({ subscript: first, value: value(), append, label });
            else {
              compoundArrays++;
              try {
              position++; whitespace();
              while (source[position] === '\n') { position++; whitespace(); }
              while (position < source.length && source[position] !== ')') {
                const begin = position;
                let key: number | null = null, appendElement = false;
                let bracket: Word | undefined;
                if (source[position] === '[') {
                  key = subscript(); position = continued(position);
                  const equals = source[position] === '+' ? continued(position + 1) : position;
                  if (source[equals] === '=') {
                    appendElement = source[position] === '+'; position = equals + 1;
                  } else {
                    bracket = children.pop()!; spans.pop(); key = null;
                  }
                }
                const label = key === null ? '' : joinValues(source.slice(begin, position));
                const valueStart = position, valueIndex = value();
                if (position === valueStart && key === null && !bracket) syntax('Expected array element');
                if (bracket) {
                  const tail = children[valueIndex]!;
                  const parts: WordPart[] = [{ kind: 'text', value: '[', quoted: false }, ...(rawWords.get(bracket) ?? bracket.parts),
                    { kind: 'text', value: ']', quoted: false }, ...(position === valueStart ? [] : rawWords.get(tail) ?? tail.parts)];
                  const braces = compileBraces(parts, maxSyntaxDepth === undefined ? undefined : maxSyntaxDepth - depth - 1);
                  const ordinary: Word = { parts: expandTildes(parts, null), ...(braces ? { braces } : {}), assignment: null, plain: null,
                    spelling: spelling(offsets[begin]!, offsets[position]!) };
                  rawWords.set(ordinary, parts); children[valueIndex] = ordinary; spans.at(-1)!.start = begin;
                }
                let brace: number | undefined;
                if (key !== null) {
                  const parts: WordPart[] = [{ kind: 'text', value: '[', quoted: false }, ...(rawWords.get(children[key]!) ?? children[key]!.parts),
                    { kind: 'text', value: appendElement ? ']+=' : ']=', quoted: false }, ...(rawWords.get(children[valueIndex]!) ?? children[valueIndex]!.parts)];
                  const braces = compileBraces(parts, maxSyntaxDepth === undefined ? undefined : maxSyntaxDepth - depth - 1);
                  if (braces) { brace = children.length; children.push({ parts: expandTildes(parts, null), braces, assignment: null, plain: null }); }
                }
                elements.push({ subscript: key, value: valueIndex, append: appendElement, label, ...(brace === undefined ? {} : { brace }) });
                whitespace(); while (source[position] === '\n') { position++; whitespace(); }
              }
              if (source[position] !== ')') syntax('Unclosed array assignment');
              position++;
              if (inputUnit?.compound && compoundArrays === 1 && depth === 0 && position !== source.length) { position--; syntax('Unexpected token'); }
              } finally { compoundArrays--; }
            }
            const arrayWord: Word = { parts: [], endLine: endLine() - callLine + line, assignment: name + (append ? '+' : ''), plain: null, spelling: spelling(offsets[start]!, offsets[position]!), array: { compound, elements, words: children, label,
              ...(first !== null && compound ? { error: 'cannot assign list to array member' as const } : first !== null && !children[first]!.parts.length ? { error: 'bad array subscript' as const } : {}) } };
            if (compound) for (const child of children) if (operandFailures.has(child)) for (const part of child.parts) {
              if (part.kind === 'bad-substitution') part.diagnostic = `array assign: unexpected EOF while looking for matching \`${operandFailures.get(child)!}'`;
            }
            if (declaration) {
              const parts: WordPart[] = [];
              let cursor = start;
              for (const span of [...spans, { start: position, end: position, index: -1 }]) {
                const units: Value[] = [];
                for (let offset = continued(cursor); offset < span.start; offset = continued(offset + 1)) units.push(source[offset]!);
                const literal = joinValues(units);
                if (literal.length) parts.push(typeof literal === 'string' ? { kind: 'text', value: literal, quoted: false } : { kind: 'bytes', value: literal, quoted: false });
                if (span.index >= 0) parts.push(...(rawWords.get(children[span.index]!) ?? children[span.index]!.parts));
                cursor = span.end;
              }
              arrayWord.parts = expandTildes(parts, null);
              const braces = compileBraces(parts, maxSyntaxDepth === undefined ? undefined : maxSyntaxDepth - depth - 1);
              if (braces) arrayWord.braces = braces;
            }
            if (!words.length) simpleLine = commandLines.get(offset)?.line ?? endLine() - (inputUnit?.backtick?.callOffset ?? 0);
            words.push(arrayWord);
            whitespace(); continue;
          }
        }
        const start = offsets[position]!, previousPrefix = prefixWord;
        let value: Word;
        prefixWord = assigning;
        try { value = word(depth); } finally { prefixWord = previousPrefix; }
        value.endLine = endLine() - callLine + line;
        if (!words.length) { functionStart = start; functionEnd = offsets[position]!; simpleLine = commandLines.get(offset)?.line ?? endLine() - (inputUnit?.backtick?.callOffset ?? 0); }
        words.push(value);
        if (assigning && value.assignment === null) {
          assigning = false; declaration = ['local', 'declare', 'typeset', 'readonly', 'export'].includes(value.plain ?? '') && !inputUnit?.disabledBuiltins?.includes(value.plain ?? '');
        }
        whitespace();
      }
    }
    if (!words.length && !redirects.length) grammar("Expected command");
    if (words.length === 1 && source[position] === "(") return definition(words[0]!, functionStart, functionEnd, true);
    const reserved = words[0]?.plain ?? null;
    if (reserved === '}') grammar("Unexpected closing brace");
    if (reserved !== null && ["if", "then", "elif", "else", "fi", "for", "while", "until", "do", "done", "case", "esac", "select", "function", "coproc", "[["].includes(reserved)) unsupported(`compound command ${reserved}`);
    if (typeof source[position] === 'string' && "<>(".includes(source[position] as string)) unsupported("redirection or compound command");
    if (simpleLine !== line) {
      const pending = [...words];
      while (pending.length) {
        const word = pending.pop()!;
        if (word.array) pending.push(...word.array.words);
        for (const part of word.parts) {
          if (part.kind === 'substitution') {
            const deferred = scripts[part.script]!.backtick!;
            if (deferred.lines) reprint(part.script, simpleLine);
            else deferred.lineOffset = (deferred.lineOffset ?? 0) + simpleLine - line;
          } else if (part.kind === 'parameter' || part.kind === 'arithmetic' || part.kind === 'arithmetic-subscript') {
            pending.push(part.word); if (part.kind === 'parameter' && part.subscript) pending.push(part.subscript);
          }
        }
      }
    }
    return { kind: "simple", words, offset, line: simpleLine, callLine: callLine + simpleLine - line, endLine: endLine(), negate, redirects };
    } finally { wordOwner = previousOwner; }
  }

  function pipeline(depth: number): Command {
    const commands = [command(depth, true)];
    while (token('|') && !token('||')) {
      position += token('|');
      if (source[position] === "&") {
        position++;
        commands.at(-1)!.redirects.push({ fd: 2, operator: '>&', word: {
          parts: [{ kind: 'text', value: '1', quoted: false }], assignment: null, plain: '1',
        } });
      }
      whitespace();
      while (source[position] === "\n") { newline(); whitespace(); }
      if (keyword("!")) unsupported("negation after pipe");
      commands.push(command(depth));
    }
    const first = commands[0]!;
    if (commands.length === 1) return first;
    const negate = first.negate;
    first.negate = false;
    const stages = commands.map(command => {
      const id = scripts.length;
      scripts.push({ lists: [{ commands: [command], operators: [] }] });
      return id;
    });
    return { kind: "pipeline", stages, offset: first.offset, line: first.line, endLine: commands.at(-1)!.endLine, negate, redirects: [] };
  }

  function script(depth: number, terminators: string[] = []): number {
    const prompt = expandingPrompt, processes = operandProcesses; expandingPrompt = false; operandProcesses = undefined;
    try {
    let complete = false;
    if (maxSyntaxDepth !== undefined && depth > maxSyntaxDepth) throw new Error("Syntax depth limit exceeded");
    const id = scripts.length;
    const lists: AndOr[] = [];
    scripts.push({ lists });
    whitespace();
    while (source[position] === "\n") { newline(); whitespace(); if (position === source.length) complete = true; }
    expandAlias(true);
    while (position < source.length && !terminators.some(value => value === ")" ? source[position] === ")" : value.startsWith(";") ? token(value) : keyword(value))) {
      if (source[position] === '\n') {
        const original = offsets[position]! < aliasStart;
        newline(); whitespace();
        if (depth === 0 && inputUnit && !reference && original) { complete = true; break; }
        expandAlias(true); continue;
      }
      const list: AndOr = { commands: [pipeline(depth)], operators: [] };
      while (token('&&') || token('||')) {
        const operator = token('&&') ? '&&' : '||';
        list.operators.push(operator);
        position += token(operator);
        whitespace();
        while (source[position] === "\n") { newline(); whitespace(); }
        list.commands.push(pipeline(depth));
      }
      lists.push(list);
      if (source[position] === '\n') list.newline = true;
      if (position === source.length) break;
      if (terminators.some(value => value.startsWith(";") && token(value))) break;
      if (terminators.includes(")") && source[position] === ")") break;
      if (list.commands.at(-1)!.kind !== "simple" && terminators.some(keyword)) break;
      if (source[position] !== ";" && source[position] !== "\n" && source[position] !== "&") unsupported("list separator");
      if (source[position] === "&") list.background = true;
      if (source[position] === "\n") {
        newline();
        if (depth === 0 && inputUnit && !reference && offsets[position - 1]! < aliasStart) { complete = true; break; }
      } else position++;
      whitespace();
      if (source[position] === '\n' && depth === 0 && inputUnit && !reference && offsets[position]! < aliasStart) { newline(); complete = true; break; }
      while (source[position] === "\n") { newline(); whitespace(); }
      expandAlias(true);
    }
    if (position === source.length && documents.length) newline();
    if (depth > 0 && terminators.length && !lists.length && !terminators.includes(")") && !terminators.includes("esac")) grammar("Empty compound command body");
    if (depth === 0 && inputUnit && !reference) {
      if (inputUnit.partial && (!complete || position === source.length && source.at(-1) !== '\n')) throw new IncompleteSource('Incomplete source input unit');
      scripts[id]!.next = inputUnit.file && position === source.length ? input.length : offsets[position]!;
    }
    return id;
    } finally { expandingPrompt = prompt; operandProcesses = processes; }
  }
  try {
    if (inputUnit?.prompt) {
      const id = scripts.length; scripts.push({ lists: [] });
      const operand = word(0, false, undefined, true);
      scripts[id]!.lists.push({ commands: [{ kind: 'simple', words: [operand], offset: 0, line: 1, endLine: sourceLine(input.length), negate: false, redirects: [] }], operators: [] });
    } else script(0);
    if (documents.length) syntax("Unclosed here-document"); }
  catch (reason) {
    scripts.length = start;
    if (inputUnit?.compound && reason instanceof SyntaxError) {
      const begin = indexValue(input, '(') + 1, body = sliceValue(input, begin, -1);
      const offset = Math.max(0, (offsets[position] ?? input.length) - begin);
      let line = 1, lineStart = 0, lineEnd = indexValue(body, '\n');
      while (lineEnd >= 0 && lineEnd < offset) { line++; lineStart = lineEnd + 1; lineEnd = indexValue(body, '\n', lineStart); }
      if (unmatchedQuote !== undefined) { scripts.push({ lists: [], error: `array assign: line ${line}: unexpected EOF while looking for matching \`${unmatchedQuote}'` }); return scripts; }
      const token = source[position] ?? 'end of file';
      scripts.push({ lists: [], error: joinValues([`array assign: line ${line}: syntax error near unexpected token `, "`", token, "'\n", `array assign: line ${line}: `, "`", sliceValue(body, lineStart, lineEnd < 0 ? body.length : lineEnd), "'"]) });
      return scripts;
    }
    if (reason === requestedTranslation && requestedTranslation) { scripts.push({ lists: [], translation: requestedTranslation }); return scripts; }
    if (!(reason instanceof IncompleteSource) && reason instanceof SyntaxError && inputUnit && !reference && (inputUnit.offset > 0 || inputUnit.backtick || warnings.length)) { requestedTranslation = undefined; scripts.push({ lists: [], error: inputUnit.backtick?.prompt ? substitutionDiagnostic(reason, 0) : reason.message, ...(reason instanceof GrammarError ? { grammarError: true as const } : {}) }); }
    else throw reason;
  }
  if (requestedTranslation) { scripts.length = start; scripts.push({ lists: [], translation: requestedTranslation }); return scripts; }
  if (warnings.length) scripts[start]!.warnings = warnings;
  // Process substitutions start at the completed enclosing command's line.
  for (let index = start; index < scripts.length; index++) for (const list of scripts[index]!.lists) for (const command of list.commands) {
    const words = lineWords(command);
    while (words.length) {
      const word = words.pop()!;
      if (word.array) words.push(...word.array.words);
      for (const part of word.parts) {
        if (part.kind === 'process') reprint(part.script, command.endLine, command.line);
        else if (part.kind === 'parameter' || part.kind === 'arithmetic' || part.kind === 'arithmetic-subscript') {
          words.push(part.word); if (part.kind === 'parameter' && part.subscript) words.push(part.subscript);
        }
      }
    }
  }
  return scripts;
}

export function expand(part: Exclude<WordPart, { kind: "substitution" | "process" | "parameter" | "arithmetic" | "arithmetic-subscript" | 'bad-substitution' }> | { kind: "value"; value: Value; quoted: boolean; braced?: true } |
  { kind: "vector"; value: "@" | "*"; values: readonly Value[]; quoted: boolean },
  variables: Variables, status: number, positional: readonly Value[], mode: ExpansionMode, state: Expansion, argv0: Value, work: (amount: number) => void, directoryStack: readonly string[] = [], namerefs: readonly string[] = [], environment?: VariableState): void {
  if (part.kind === 'tilde') {
    const digits = part.value[0] === '+' || part.value[0] === '-' ? part.value.slice(1) : part.value;
    let home: Value | undefined;
    if (digits && [...digits].every(character => character >= '0' && character <= '9')) {
      const index = part.value[0] === '-' ? directoryStack.length - Number(digits) : Number(digits);
      if (index === 0) home = readVariable(variables, 'PWD', work, namerefs, environment);
      else if (index > 0 && index <= directoryStack.length) home = directoryStack[index - 1];
    } else {
      const name = part.value === '' ? 'HOME' : part.value === '-' ? 'OLDPWD' : part.value === '+' ? 'PWD' : undefined;
      home = name !== undefined ? readVariable(variables, name, work, namerefs, environment) : undefined;
    }
    part = { kind: 'value', value: home ?? '~' + part.value, quoted: home !== undefined };
  }
  const fields = state.fields;
  const patterns = state.patterns;
  let { value, pattern, present, whitespace } = state;
  const assignment = mode === "scalar" || mode === "assignment" || mode === "pattern" || mode === "replacement" || mode === "regex";
  const ifs = readVariable(variables, 'IFS', work, namerefs, environment) ?? " \t\n";
  const unicode = !['C', 'POSIX'].some(locale => locale === (readVariable(variables, 'LC_ALL', work, namerefs, environment) || readVariable(variables, 'LC_CTYPE', work, namerefs, environment) || readVariable(variables, 'LANG', work, namerefs, environment)));
  const separators = valueCharacters(ifs, unicode);
  const separatorBytes = new Set(valueBytes(ifs));
  const join = separators[0] ?? "";
  const vector = part.kind === "vector" || part.kind === "variable" && (part.value === "@" || part.value === "*");
  if (part.kind === "vector") positional = part.values;
  let values = vector
    ? part.quoted && part.value === "@" && !assignment ? positional
      : !part.quoted && !assignment && !ifs.length ? positional
        : [joinValues(positional, part.value === "@" && assignment ? part.kind === 'vector' && part.quoted && mode === 'assignment' ? join.length ? join : ' ' : " " : join)]
    : part.kind === "text" || part.kind === "bytes" || part.kind === "value" ? [part.value]
      : [part.value === "#" ? String(positional.length)
        : part.value === "?" ? String(status) : part.value[0]! >= "0" && part.value[0]! <= "9" ? Number(part.value) === 0 ? argv0 : positional[Number(part.value) - 1] ?? ""
          : readVariable(variables, part.value, work, [], environment) ?? ""];
  if (part.kind === 'length') {
    const variable = variables[part.value];
    if (variable !== undefined && typeof variable === 'object' && !Array.isArray(variable) && (variable.kind === 'random' || variable.kind === 'srandom' || variable.kind === 'seconds' || variable.kind === 'epoch-seconds' || variable.kind === 'epoch-realtime')) sampleDynamic(variable, environment);
  }
  if (part.kind === "length") values = [String(part.value === "@" || part.value === "*" ? positional.length : valueCharacters(values[0]!, unicode).length)];
  let trailingSplit = false;
  if (vector && part.value === '@' && part.quoted && !assignment && unicode && (part.kind === 'vector' || part.kind === 'variable' && part.braced)) {
    if ([...separatorBytes].some(byte => byte >= 128)) values = values.flatMap(value => {
      const fields: Value[] = [];
      let pieces: Value[] = [];
      // Bash protects the leading byte of each quoted multibyte character here,
      // then applies its byte IFS table to the remaining bytes.
      for (const character of valueCharacters(value)) {
        const bytes = valueBytes(character);
        let start = 0;
        for (let index = 1; index < bytes.length; index++) if (separatorBytes.has(bytes[index]!)) {
          pieces.push(Array.from(bytes.subarray(start, index))); fields.push(joinValues(pieces)); pieces = []; start = index + 1;
        }
        pieces.push(Array.from(bytes.subarray(start)));
      }
      const last = joinValues(pieces);
      trailingSplit = fields.length > 0 && last === '';
      fields.push(last);
      return fields;
    });
  }
  for (let index = 0; index < values.length; index++) {
    if (index > 0 && present) { fields.push(value); patterns.push(pattern); value = ""; pattern = ""; present = false; whitespace = false; }
    if (mode === "pattern" && part.quoted && values[index] === "") state.quotedEmpty = true;
    if (mode === 'regex') {
      work(values[index]!.length + 1);
      (state.regex ??= []).push({ value: values[index]!, quoted: part.quoted });
    }
    const text = mode === "pattern" && part.quoted ? joinValues(valueCharacters(values[index]!).map(character => joinValues(["\\", character])))
      : mode === 'replacement' && part.quoted ? joinValues(valueCharacters(values[index]!).map(character => character === '&' || character === '\\' ? joinValues(['\\', character]) : character)) : values[index]!;
    if (part.kind === "text" || part.kind === "bytes" || part.quoted || assignment) {
      value = joinValues([value, text]);
      if (mode === 'fields') pattern = joinValues([pattern, part.quoted ? joinValues(valueCharacters(text).map(character => character === '/' ? character : joinValues(['\\', character]))) : text]);
      present = true;
      whitespace = false;
    } else {
      let pieces: Value[] = [value], patternPieces: Value[] = [pattern];
      for (const character of valueCharacters(text, unicode)) {
        if (separators.some(separator => equalValues(separator, character)) || typeof character !== 'string' && character.length === 1 && separatorBytes.has(character[0]!)) {
          value = joinValues(pieces); pattern = joinValues(patternPieces);
          if (typeof character === 'string' && " \t\n".includes(character)) {
            if (present) { fields.push(value); patterns.push(pattern); value = ""; pattern = ""; present = false; whitespace = true; }
          } else {
            if (!whitespace) { fields.push(value); patterns.push(pattern); }
            value = ""; pattern = ""; present = false; whitespace = false;
          }
          pieces = [value]; patternPieces = [pattern];
        } else { pieces.push(character); if (mode === 'fields') patternPieces.push(character); present = true; whitespace = false; }
      }
      value = joinValues(pieces); pattern = joinValues(patternPieces);
    }
  }
  state.value = value;
  state.pattern = pattern;
  state.present = trailingSplit ? false : present;
  state.whitespace = whitespace;
}
