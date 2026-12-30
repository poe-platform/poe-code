import { ScadSyntaxError, type Argument, type Binding, type Diagnostic, type Expression, type Parameter, type SourceLocation, type Statement } from "./ast.js";
import { Lexer, type Token } from "./lexer.js";

export interface ParseOptions {
  filename?: string;
  maxSourceBytes?: number;
  maxNodes?: number;
  maxDepth?: number;
  signal?: AbortSignal;
  onDiagnostic?: (diagnostic: Diagnostic) => void;
}

const precedence: Readonly<Record<string, number>> = {
  "||": 1, "&&": 2, "==": 3, "!=": 3, "<": 4, "<=": 4, ">": 4, ">=": 4,
  "|": 5, "&": 6, "<<": 7, ">>": 7,
  "+": 8, "-": 8, "*": 9, "/": 9, "%": 9, "^": 10
};

class Parser {
  private readonly lexer: Lexer;
  private readonly tokens: Token[] = [];
  private nodes = 0;
  private depth = 0;
  private readonly maxNodes: number;
  private readonly maxDepth: number;

  constructor(source: string, private readonly options: ParseOptions) {
    options.signal?.throwIfAborted();
    for (const name of ["maxSourceBytes", "maxNodes", "maxDepth"] as const) {
      const value = options[name];
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) throw new RangeError(`${name} must be a nonnegative safe integer`);
    }
    const file = options.filename ?? "<input>";
    if (new TextEncoder().encode(source).byteLength > (options.maxSourceBytes ?? 16 * 1024 * 1024))
      throw new ScadSyntaxError("source byte limit exceeded", { file, offset: 0, line: 1, column: 1 });
    this.maxNodes = options.maxNodes ?? 1_000_000;
    this.maxDepth = options.maxDepth ?? 256;
    this.lexer = new Lexer(source, file, options.onDiagnostic);
  }

  private peek(distance = 0): Token {
    while (this.tokens.length <= distance) this.tokens.push(this.lexer.next());
    return this.tokens[distance]!;
  }

  private take(): Token {
    this.options.signal?.throwIfAborted();
    const token = this.peek();
    this.tokens.shift();
    return token;
  }

  private accept(text: string): boolean {
    if (!this.is(text)) return false;
    this.take(); return true;
  }

  private is(text: string): boolean {
    const token = this.peek();
    return (token.kind === "symbol" || token.kind === "identifier") && token.text === text;
  }

  private expect(text: string): Token {
    if (!this.is(text)) this.fail(`expected '${text}'`);
    return this.take();
  }

  private identifier(): Token {
    if (this.peek().kind !== "identifier") this.fail("expected identifier");
    return this.take();
  }

  private fail(message: string): never { throw new ScadSyntaxError(message, this.peek().location); }

  private node<T extends Expression | Statement>(value: T): T {
    if (++this.nodes > this.maxNodes) throw new ScadSyntaxError("syntax node limit exceeded", value.location);
    return value;
  }

  private enter(): void {
    if (++this.depth > this.maxDepth) this.fail("syntax depth limit exceeded");
  }

  parse(): Statement[] {
    const result: Statement[] = [];
    while (this.peek().kind !== "eof") result.push(this.statement());
    return result;
  }

  private statement(): Statement {
    this.enter();
    try {
      const location = this.peek().location;
      if (this.accept(";")) return this.node({ kind: "empty", location });
      if (this.accept("{")) {
        const statements: Statement[] = [];
        while (!this.accept("}")) {
          if (this.peek().kind === "eof") this.fail("expected '}'");
          statements.push(this.statement());
        }
        return this.node({ kind: "block", statements, location });
      }
      if (this.is("include") || this.is("use")) {
        const kind = this.take().text as "include" | "use";
        if (this.peek().kind !== "path") this.fail("expected library path");
        return this.node({ kind, path: this.take().text, location });
      }
      if (this.accept("module")) {
        const name = this.identifier().text;
        const parameters = this.parameters();
        return this.node({ kind: "module", name, parameters, body: this.statement(), location });
      }
      if (this.accept("function")) {
        const name = this.identifier().text;
        const parameters = this.parameters();
        this.expect("=");
        const body = this.expression();
        this.expect(";");
        return this.node({ kind: "function", name, parameters, body, location });
      }
      if (this.accept("if")) {
        this.expect("("); const condition = this.expression(); this.expect(")");
        const then = this.statement();
        return this.node({ kind: "if", condition, then, ...(this.accept("else") ? { otherwise: this.statement() } : {}), location });
      }
      if (this.peek().kind === "identifier" && this.peek(1).text === "=") {
        const name = this.take().text; this.take();
        const value = this.expression(); this.expect(";");
        return this.node({ kind: "assignment", name, value, location });
      }
      const modifiers: string[] = [];
      while (["!", "#", "%", "*"].some(text => this.is(text))) modifiers.push(this.take().text);
      if (modifiers.length && (this.is("if") || this.is("{")))
        return this.node({ kind: "call", name: "union", arguments: [], children: [this.statement()], modifiers, location });
      const name = this.identifier().text;
      const args = this.arguments();
      const children = this.accept(";") ? [] : [this.statement()];
      return this.node({ kind: "call", name, arguments: args, children, modifiers, location });
    } finally { this.depth--; }
  }

  private parameters(): Parameter[] {
    this.expect("(");
    const result: Parameter[] = [];
    if (this.accept(")")) return result;
    do {
      if (this.is(")")) break;
      const name = this.identifier().text;
      result.push({ name, ...(this.accept("=") ? { value: this.expression() } : {}) });
    } while (this.accept(","));
    this.expect(")");
    return result;
  }

  private arguments(): Argument[] {
    this.expect("(");
    const result: Argument[] = [];
    if (this.accept(")")) return result;
    do {
      if (this.is(")")) break;
      let name: string | undefined;
      if (this.peek().kind === "identifier" && this.peek(1).text === "=") { name = this.take().text; this.take(); }
      result.push({ ...(name === undefined ? {} : { name }), value: this.expression() });
    } while (this.accept(","));
    this.expect(")");
    return result;
  }

  private bindings(): Binding[] {
    const result: Binding[] = [];
    if (this.is(")") || this.is(";")) return result;
    do {
      if (this.is(")") || this.is(";")) break;
      const name = this.identifier().text; this.expect("=");
      result.push({ name, value: this.expression() });
    } while (this.accept(","));
    return result;
  }

  private expression(minimum = 0): Expression {
    this.enter();
    try {
      let left = this.primary();
      for (;;) {
        const token = this.peek();
        if (this.is("(")) {
          left = this.node({ kind: "invoke", callee: left, arguments: this.arguments(), location: left.location });
          continue;
        }
        if (this.accept("[")) {
          const index = this.expression(); this.expect("]");
          left = this.node({ kind: "index", target: left, index, location: left.location }); continue;
        }
        if (this.accept(".")) {
          left = this.node({ kind: "member", target: left, name: this.identifier().text, location: left.location }); continue;
        }
        const level = token.kind === "symbol" ? precedence[token.text] : undefined;
        if (level === undefined || level < minimum) break;
        this.take();
        const right = this.expression(token.text === "^" ? level : level + 1);
        left = this.node({ kind: "binary", operator: token.text, left, right, location: left.location });
      }
      if (minimum === 0 && this.accept("?")) {
        const then = this.expression(); this.expect(":"); const otherwise = this.expression();
        left = this.node({ kind: "conditional", condition: left, then, otherwise, location: left.location });
      }
      return left;
    } finally { this.depth--; }
  }

  private primary(): Expression {
    const token = this.take();
    const location = token.location;
    if (token.kind === "number") return this.node({ kind: "literal", value: Number(token.text), location });
    if (token.kind === "string") return this.node({ kind: "literal", value: token.text, location });
    if (token.text === "(") {
      const value = this.expression(); this.expect(")"); return value;
    }
    if (token.text === "[") return this.vector(location);
    if (["+", "-", "!", "~"].includes(token.text)) return this.node({ kind: "unary", operator: token.text, operand: this.expression(10), location });
    if (token.text === "true" || token.text === "false" || token.text === "undef")
      return this.node({ kind: "literal", value: token.text === "undef" ? undefined : token.text === "true", location });
    if (token.text === "function") return this.node({ kind: "function", parameters: this.parameters(), body: this.expression(), location });
    if (token.text === "let") {
      this.expect("("); const bindings = this.bindings(); this.expect(")");
      return this.node({ kind: "let", bindings, body: this.expression(), location });
    }
    if (token.text === "echo" || token.text === "assert") {
      const args = this.arguments();
      const next = this.peek();
      const ends = next.kind === "eof" || [";", ",", ")", "]", "}", ":", "else"].some(text => this.is(text));
      return this.node({ kind: "prefix", name: token.text, arguments: args, ...(ends ? {} : { body: this.expression() }), location });
    }
    if (token.text === "each") return this.node({ kind: "each", body: this.expression(), location });
    if (token.text === "for") {
      this.expect("("); const bindings = this.bindings();
      if (this.accept(";")) {
        const condition = this.expression(); this.expect(";"); const updates = this.bindings(); this.expect(")");
        return this.node({ kind: "forC", bindings, condition, updates, body: this.expression(), location });
      }
      this.expect(")");
      return this.node({ kind: "for", bindings, body: this.expression(), location });
    }
    if (token.text === "if") {
      this.expect("("); const condition = this.expression(); this.expect(")"); const then = this.expression();
      return this.node({ kind: "if", condition, then, ...(this.accept("else") ? { otherwise: this.expression() } : {}), location });
    }
    if (token.kind === "identifier") return this.node({ kind: "identifier", name: token.text, location });
    throw new ScadSyntaxError("expected expression", location);
  }

  private vector(location: SourceLocation): Expression {
    if (this.accept("]")) return this.node({ kind: "vector", elements: [], location });
    const first = this.expression();
    if (this.accept(":")) {
      const second = this.expression();
      const result: Expression = this.accept(":")
        ? { kind: "range", start: first, step: second, end: this.expression(), location }
        : { kind: "range", start: first, end: second, location };
      this.expect("]"); return this.node(result);
    }
    const elements = [first];
    while (this.accept(",")) {
      if (this.is("]")) break;
      elements.push(this.expression());
    }
    this.expect("]");
    return this.node({ kind: "vector", elements, location });
  }
}

export function parseScad(source: string, options: ParseOptions = {}): Statement[] {
  return new Parser(source, options).parse();
}
