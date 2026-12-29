import { createTrackedProxy } from "../platform/types.js";
import type { Position, Token, TokenType } from "./tokenizer.js";
import type { CompactSourcePositions } from "./compact-spans.js";

const types: readonly TokenType[] = [
  "identifier",
  "private-identifier",
  "keyword",
  "escaped-keyword",
  "numeric",
  "regex",
  "string",
  "template",
  "punctuator",
  "eof",
  "template-head",
  "template-middle",
  "template-tail"
];
const stride = 3;
const legacyEscape = 256;
const tokenCacheSize = 256;
type TokenReader = (index: number) => Token | undefined;
const readers = new WeakMap<Token[], TokenReader>();
const registerReader: (tokens: Token[], reader: TokenReader) => unknown = WeakMap.prototype.set.bind(readers);

// Only compiler-owned facades have a numeric reader. Ordinary arrays and foreign
// proxies retain their indexed access semantics; no property lookup certifies them.
export const compactTokenReader: (tokens: Token[]) => TokenReader | undefined = WeakMap.prototype.get.bind(readers);

/** Private indexed compiler storage; the public tokenizer stays eager. */
export class CompactTokens {
  private rows = new Uint32Array(1024 * stride);
  private readonly values: string[] = [];
  private readonly templates = new Map<number, Token["templateExpressions"]>();
  private readonly tokens = new Map<number, Token>();
  private last?: Token;
  private readonly parserToken?: (type: TokenType, value: string, start: number, end: number) => Token;

  constructor(readonly sourcePositions: CompactSourcePositions, lazyPositions = false) {
    registerReader(this.indexed, index => this.get(index));
    if (!lazyPositions) return;
    // Compiler lookahead usually reads only type/value. These private tokens
    // need no own enumerable coordinates; ordinary tokenizer output stays eager.
    // Once observed, each coordinate keeps its identity even after cache eviction.
    class ParserToken implements Token {
      #start: number | Position;
      #end: number | Position;
      constructor(public type: TokenType, public value: string, start: number, end: number) {
        this.#start = start;
        this.#end = end;
      }
      get start(): Position {
        if (typeof this.#start === "number") this.#start = sourcePositions.position(this.#start);
        return this.#start;
      }
      get end(): Position {
        if (typeof this.#end === "number") this.#end = sourcePositions.position(this.#end);
        return this.#end;
      }
    }
    this.parserToken = (type, value, start, end) => new ParserToken(type, value, start, end);
  }

  // Only indexing, iteration, length, push and at are used by the lexer/parser.
  // Historical tokens are materialized on demand in a bounded cache.
  readonly indexed: Token[] = createTrackedProxy([] as Token[], {
    get: (target, key, receiver) => {
      if (key === "length") return this.values.length;
      if (key === "push") return this.push;
      const index = arrayIndex(key);
      return index === undefined ? Reflect.get(target, key, receiver) : this.get(index);
    },
    set: () => {
      throw new TypeError("Compiler token rows cannot be reassigned.");
    }
  });

  finish(): Token[] {
    // Parsing needs every token's row initially, but not spare growth capacity.
    this.rows = this.rows.slice(0, this.values.length * stride);
    if (this.last) {
      this.last.start = this.sourcePositions.position(this.last.start.offset);
      this.last.end = this.sourcePositions.position(this.last.end.offset);
    }
    return this.indexed;
  }

  truncate(length: number): void {
    this.last = this.get(length - 1);
    this.values.length = length;
    for (const index of this.tokens.keys()) if (index >= length) this.tokens.delete(index);
    for (const index of this.templates.keys()) if (index >= length) this.templates.delete(index);
  }

  private push = (token: Token): number => {
    // String/template scanners annotate the last token after publishing it.
    // Commit those annotations before that token becomes a historical row.
    if (this.last !== undefined) {
      const previous = this.values.length - 1;
      if (this.last.legacyEscape) this.rows[previous * stride + 2] |= legacyEscape;
      if (this.last.templateExpressions !== undefined)
        this.templates.set(previous, this.last.templateExpressions);
    }
    const index = this.values.length;
    const base = index * stride;
    if (base + stride > this.rows.length) {
      const rows = new Uint32Array(this.rows.length * 2);
      rows.set(this.rows);
      this.rows = rows;
    }
    this.rows.set([token.start.offset, token.end.offset, types.indexOf(token.type)], base);
    this.values.push(token.value);
    this.last = token;
    return index + 1;
  };

  private get(index: number): Token | undefined {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.values.length) return undefined;
    if (index === this.values.length - 1) return this.last;
    const cached = this.tokens.get(index);
    if (cached !== undefined) return cached;
    const base = index * stride;
    const bits = this.rows[base + 2]!;
    const token: Token = this.parserToken?.(
      types[bits & 255]!, this.values[index]!, this.rows[base]!, this.rows[base + 1]!
    ) ?? {
      type: types[bits & 255]!,
      value: this.values[index]!,
      start: this.sourcePositions.position(this.rows[base]!),
      end: this.sourcePositions.position(this.rows[base + 1]!)
    };
    if (bits & legacyEscape) token.legacyEscape = true;
    const expressions = this.templates.get(index);
    if (expressions !== undefined) token.templateExpressions = expressions;
    if (this.tokens.size === tokenCacheSize) this.tokens.delete(this.tokens.keys().next().value!);
    this.tokens.set(index, token);
    return token;
  }
}

function arrayIndex(key: string | symbol): number | undefined {
  if (typeof key !== "string") return undefined;
  const index = Number(key);
  return Number.isSafeInteger(index) && index >= 0 && String(index) === key ? index : undefined;
}
