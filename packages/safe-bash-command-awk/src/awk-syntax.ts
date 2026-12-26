import { decodeString, strtonum } from "./float.js";
export { decodeString };
import { validateFormat } from "./awk-values.js";
import { ProgramError, type Budget } from "safe-bash-io-engine/commands/text-programs/shared";
import { BytePattern as Pattern } from "safe-bash-regex-engine/text/regex";

export type Expression = { kind: "number"; value: number } | { kind: "string"; value: string }
  | { kind: "regex"; pattern: Pattern; source?: string } | { kind: "variable"; name: string }
  | { kind: "field"; index: Expression } | { kind: "array"; name: string; indexes: Expression[]; parent?: Expression }
  | { kind: "tuple"; items: Expression[] }
  | { kind: "unary"; operator: string; operand: Expression; postfix: boolean }
  | { kind: "binary"; operator: string; left: Expression; right: Expression }
  | { kind: "conditional"; condition: Expression; yes: Expression; no: Expression }
  | { kind: "getline"; target?: Expression; file?: Expression; pipe?: Expression; coprocess?: boolean }
  | { kind: "call"; name: string; args: Expression[]; indirect?: boolean };

export type Statement = { kind: "switch"; value: Expression; cases: { value?: Expression; body: Statement[] }[] } | { kind: "block"; body: Statement[] } | { kind: "expression"; expression: Expression }
  | { kind: "print"; formatted: boolean; args: Expression[]; redirect?: { append: boolean; destination: Expression; pipe?: boolean; coprocess?: boolean } }
  | { kind: "if"; condition: Expression; yes: Statement; no?: Statement }
  | { kind: "while"; condition: Expression; body: Statement }
  | { kind: "do"; condition: Expression; body: Statement }
  | { kind: "for"; initial?: Expression; condition?: Expression; update?: Expression; body: Statement }
  | { kind: "foreach"; variable: string; array: Expression; body: Statement }
  | { kind: "flow"; flow: "break" | "continue" | "next" | "nextfile" | "return" | "exit"; value?: Expression }
  | { kind: "delete"; target: Extract<Expression, { kind: "array" | "variable" }> };

export interface Rule { readonly pattern?: Expression; readonly end?: Expression; readonly action: Statement }
export interface AwkFunction { readonly parameters: string[]; readonly arrays: Set<string>; readonly body: Statement }
export class AwkInclude extends Error { constructor(readonly path: string) { super(`missing include ${path}`); } }

export interface AwkProgram { readonly compatibility?: "posix" | "traditional"; readonly locations?: ReadonlyMap<Statement, number>; readonly globals?: ReadonlySet<string>; readonly ordchr?: boolean; readonly begin: Statement[]; readonly beginFile: Statement[]; readonly endFile: Statement[]; readonly end: Statement[]; readonly rules: Rule[]; readonly functions: Map<string, AwkFunction> }

interface Token { readonly kind: "name" | "number" | "string" | "operator" | "boundary" | "end"; readonly text: string; readonly offset: number; readonly line: number }

class Lexer {
  private offset = 0;
  private line = 1;
  private source: string;
  // Reverse source order lets nested includes restore their caller first.
  private readonly boundaries: { offset: number; namespace: string }[] = [];
  readonly messages = new Set<string>();
  regexSource = "";
  constructor(source: string | readonly string[], private readonly budget?: Budget, private readonly compatibility = false, private readonly extension: (name: string) => void = () => {}) {
    this.source = typeof source === "string" ? source : source.join("\n");
    budget?.check(this.source);
    budget?.step(this.source.length);
    if (typeof source !== "string") {
      let offset = 0;
      for (let index = 0; index < source.length - 1; index++) {
        offset += source[index]!.length + 1;
        this.boundaries.push({ offset, namespace: "awk" });
      }
      this.boundaries.reverse();
    }
  }
  include(source: string, namespace: string): void {
    this.budget?.step(source.length);
    if (source.length + 1 + this.source.length - this.offset > (this.budget?.maxBufferBytes ?? Infinity)) throw new ProgramError("text buffer limit exceeded");
    for (const boundary of this.boundaries) {
      this.budget?.step();
      boundary.offset += source.length + 1 - this.offset;
    }
    this.boundaries.push({ offset: source.length + 1, namespace });
    this.source = source + "\n" + this.source.slice(this.offset); this.offset = 0; this.line = 1;
  }
  next(): Token {
    this.budget?.step();
    while (true) {
      if (this.boundaries.at(-1)?.offset === this.offset) return { kind: "boundary", text: this.boundaries.pop()!.namespace, offset: this.offset, line: this.line };
      if (this.offset === this.source.length) break;
      this.budget?.step();
      const character = this.source[this.offset]!;
      if (/[ \t\r]/u.test(character)) { this.offset++; continue; }
      if (character === "\\" && this.source[this.offset + 1] === "\n") { this.offset += 2; this.line++; continue; }
      if (character === "#") { while (this.offset < this.source.length && this.source[this.offset] !== "\n") { this.budget?.step(); this.offset++; } continue; }
      break;
    }
    const offset = this.offset;
    const line = this.line;
    if (offset === this.source.length) return { kind: "end", text: "", offset, line };
    const marked = this.source[offset] === "_" && this.source[offset + 1] === '"';
    if (marked) this.offset++;
    const rest = this.source.slice(this.offset);
    const name = /^[A-Za-z_][A-Za-z0-9_]*/u.exec(rest)?.[0];
    if (name) {
      this.offset += name.length;
      if (this.source.slice(this.offset, this.offset + 2) === "::") {
        this.extension("qualified names");
        this.offset += 2; const suffix = this.next();
        if (suffix.kind !== "name") throw new ProgramError("expected qualified identifier");
        return { kind: "name", text: name + "::" + suffix.text, offset, line };
      }
      return { kind: "name", text: name, offset, line };
    }
    if (!this.compatibility && (rest.startsWith("0x") || rest.startsWith("0X"))) {
      this.extension("hexadecimal constants");
      let length = 2;
      while (length < rest.length && "0123456789abcdefABCDEF".includes(rest[length]!)) length++;
      if (length > 2) { this.offset += length; return { kind: "number", text: rest.slice(0, length), offset, line }; }
    }
    const number = /^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/u.exec(rest)?.[0];
    if (number) {
      this.offset += number.length; return { kind: "number", text: number, offset, line };
    }
    if (rest[0] === '"') {
      this.offset++;
      let text = "";
      while (this.offset < this.source.length && this.source[this.offset] !== '"') {
        this.budget?.step();
        const character = this.source[this.offset++]!;
        if (character === "\n") throw new ProgramError("newline in string literal");
        text += character;
        if (character === "\\") {
          if (this.offset === this.source.length) throw new ProgramError("unterminated string literal");
          text += this.source[this.offset++]!;
        }
      }
      if (this.source[this.offset++] !== '"') throw new ProgramError("unterminated string literal");
      if (marked) this.extension("translated strings");
      const value = decodeString(text);
      if (marked) this.messages.add(value);
      return { kind: "string", text: value, offset, line };
    }
    if (rest[0] === "@") { this.offset++; return { kind: "operator", text: "@", offset, line }; }
    const operator = /^(?:\+\+|--|\+=|-=|\*=|\/=|%=|\^=|==|!=|<=|>=|&&|\|\||\|&|!~|>>|[{}()[\],;\n$+*/%^=!<>~?:|-])/u.exec(rest)?.[0];
    if (!operator) throw new ProgramError(`unsupported token '${rest[0]}' at byte ${offset}`);
    if (operator === "\n") this.line++;
    if (operator === "|&") this.extension("coprocesses");
    this.offset += operator.length;
    return { kind: "operator", text: operator, offset, line };
  }
  regex(source = ""): Pattern {
    let bracket = false;
    while (this.offset < this.source.length) {
      this.budget?.step();
      const character = this.source[this.offset++]!;
      if (character === "\\") {
        const next = this.source[this.offset++];
        if (next === undefined) break;
        source += next === "/" ? "/" : `\\${next}`;
      } else if (character === "/" && !bracket) { this.regexSource = source; return new Pattern(source, true, false, "awk"); }
      else {
        if (character === "\n") throw new ProgramError("newline in regular expression literal");
        if (character === "[") bracket = true;
        if (character === "]") bracket = false;
        source += character;
      }
    }
    throw new ProgramError("unterminated regular expression literal");
  }
}

export const builtinArities: Readonly<Record<string, readonly [number, number]>> = {
  isarray: [1, 1], typeof: [1, 1], patsplit: [2, 4], length: [0, 1], substr: [2, 3], index: [2, 2], split: [2, 4], match: [2, 3], strtonum: [1, 1],
  sub: [2, 3], gsub: [2, 3], sprintf: [1, Infinity], tolower: [1, 1], toupper: [1, 1],
  int: [1, 1], sqrt: [1, 1], exp: [1, 1], log: [1, 1], sin: [1, 1], cos: [1, 1], atan2: [2, 2], close: [1, 2],
  rand: [0, 0], srand: [0, 1], fflush: [0, 1], system: [1, 1],
  gensub: [3, 4], systime: [0, 0], strftime: [0, 3], mktime: [1, 2],
  asort: [1, 3], asorti: [1, 3], and: [2, Infinity], or: [2, Infinity], xor: [2, Infinity],
  lshift: [2, 2], rshift: [2, 2], compl: [1, 1],
};

export const ordchrArities = Object.freeze({ ...builtinArities, ord: [1, 1] as const, chr: [1, 1] as const });

const reserved = new Set(["switch", "case", "default", "BEGIN", "END", "BEGINFILE", "ENDFILE", "function", "if", "else", "while", "do", "for", "break", "continue", "next", "nextfile", "return", "exit", "delete", "print", "printf", "getline", "in"]);
const precedences: Readonly<Record<string, number>> = {
  "=": 1, "+=": 1, "-=": 1, "*=": 1, "/=": 1, "%=": 1, "^=": 1,
  "||": 3, "&&": 4, in: 5, "~": 6, "!~": 6, "==": 7, "!=": 7, "<": 7, "<=": 7, ">": 7, ">=": 7,
  "+": 9, "-": 9, "*": 10, "/": 10, "%": 10, "^": 12,
};

export function isLvalue(expression: Expression): boolean { return ["variable", "field", "array"].includes(expression.kind); }

interface SyntaxOptions {
  compatibility?: "posix" | "traditional";
  lint?: boolean;
  locations?: boolean;
}

const portableFunctions = new Set(["length", "substr", "index", "split", "match", "sub", "gsub", "sprintf", "tolower", "toupper", "int", "sqrt", "exp", "log", "sin", "cos", "atan2", "close", "rand", "srand", "fflush", "system"]);
const extensionVariables = new Set(["IGNORECASE", "FPAT", "FIELDWIDTHS", "ARGIND", "RT", "PROCINFO", "FUNCTAB", "SYMTAB"]);

export class AwkParser {
  readonly warnings = new Set<string>();
  private readonly locations = new Map<Statement, number>();
  private extension(name: string): void {
    const message = `${name} is a GNU awk extension`;
    if (this.options.compatibility) throw new ProgramError(`${message}; unavailable in ${this.options.compatibility} mode`);
    if (this.options.lint) this.warnings.add(message);
  }
  private readonly lexer: Lexer;
  private token: Token;
  private loopDepth = 0;
  private switchDepth = 0;
  private currentFunction: string | undefined;
  private phase = "record";
  private namespace = "awk";
  private parameters = new Set<string>();
  private arrays = new Set<string>();
  private readonly globals = new Set<string>();
  private readonly calls: { expression: Extract<Expression, { kind: "call" }>; owner: string | undefined }[] = [];
  private instructions = 0;
  private readonly maxProgramInstructions: number;
  constructor(source: string | readonly string[], private readonly arities = builtinArities, private readonly includes: ReadonlyMap<string, string> = new Map(), private readonly budget?: Budget, private readonly options: SyntaxOptions = {}) {
    this.maxProgramInstructions = budget?.options.maxProgramInstructions ?? Infinity;
    this.arities = { ...arities }; this.lexer = new Lexer(source, budget, options.compatibility !== undefined, name => this.extension(name)); this.token = this.lexer.next();
  }
  private instruction(): void {
    this.budget?.step();
    if (this.instructions >= this.maxProgramInstructions) throw new ProgramError("program instruction limit exceeded");
    this.instructions++;
  }
  get messages(): ReadonlySet<string> { return this.lexer.messages; }
  private advance(): Token { const previous = this.token; this.token = this.lexer.next(); return previous; }
  private at(text: string): boolean { return this.token.text === text && (this.token.kind === "operator" || this.token.kind === "name"); }
  private ended(): boolean { return this.token.kind === "end"; }
  private accept(text: string): boolean { if (!this.at(text)) return false; this.advance(); return true; }
  private expect(text: string): void { if (!this.accept(text)) throw new ProgramError(`expected '${text}' at byte ${this.token.offset}`); }
  private newlines(): void { while (this.at("\n")) this.advance(); }
  private separators(): void { while (this.at("\n") || this.at(";")) this.advance(); }
  private name(): string {
    if (this.token.kind !== "name" || reserved.has(this.token.text)) throw new ProgramError(`expected an identifier at byte ${this.token.offset}`);
    const name = this.advance().text;
    if (name.startsWith("awk::")) return name.slice(5);
    return this.namespace === "awk" || name.includes("::") || this.parameters.has(name) || Object.hasOwn(this.arities, name) || name === name.toUpperCase() ? name : this.namespace + "::" + name;
  }

  parse(): AwkProgram {
    const program: AwkProgram = { begin: [], beginFile: [], endFile: [], end: [], rules: [], functions: new Map(), ...(this.options.compatibility ? { compatibility: this.options.compatibility } : {}), ...(this.options.locations ? { locations: this.locations } : {}) };
    const included = new Set<string>();
    this.separators();
    while (this.token.kind !== "end") {
      if (this.token.kind === "boundary") {
        this.namespace = this.advance().text;
      } else if (this.accept("@")) {
        this.extension("directives");
        const directive = this.advance().text;
        if (this.token.kind !== "string") throw new ProgramError("directive requires a string literal");
        const value = this.token.text;
        if (directive === "include") {
          const source = this.includes.get(value);
          if (source === undefined) throw new AwkInclude(value);
          if (!included.has(value)) {
            included.add(value); this.lexer.include(source, this.namespace);
            this.namespace = "awk"; this.token = this.lexer.next();
          }
          else this.advance();
        } else if (directive === "namespace") { this.namespace = value; this.advance(); }
        else if (directive === "load") {
          const name = value.slice(value.lastIndexOf("/") + 1);
          if (name !== "ordchr" && name !== "ordchr.so") throw new ProgramError(`unsupported awk extension '${value}'`);
          Object.assign(this.arities, ordchrArities);
          Object.assign(program, { ordchr: true }); this.advance();
        } else throw new ProgramError(`unsupported awk directive '@${directive}'`);
      } else if (this.accept("function")) {
        this.instruction();
        const name = this.name();
        if (program.functions.has(name) || Object.hasOwn(this.arities, name)) throw new ProgramError(`duplicate or reserved function '${name}'`);
        this.expect("(");
        const parameters: string[] = [];
        if (!this.at(")")) do { this.instruction(); this.parameters.add(this.token.text); parameters.push(this.name()); } while (this.accept(",") && (this.newlines(), true));
        this.expect(")"); this.newlines();
        if (new Set(parameters).size !== parameters.length) throw new ProgramError("duplicate function parameter");
        if (parameters.some(parameter => Object.hasOwn(this.arities, parameter))) throw new ProgramError("reserved function parameter");
        const oldArrays = this.arrays;
        this.arrays = new Set(); this.currentFunction = name;
        const body = this.block();
        program.functions.set(name, { parameters, arrays: this.arrays, body });
        this.arrays = oldArrays; this.currentFunction = undefined; this.parameters.clear();
      } else if (this.at("BEGIN") || this.at("END") || this.at("BEGINFILE") || this.at("ENDFILE")) {
        if (this.at("BEGINFILE") || this.at("ENDFILE")) this.extension(this.token.text);
        this.phase = this.advance().text; this.newlines();
        program[this.phase === "BEGIN" ? "begin" : this.phase === "END" ? "end" : this.phase === "BEGINFILE" ? "beginFile" : "endFile"].push(this.block());
        this.phase = "record";
      } else {
        this.instruction();
        const line = this.token.line;
        let pattern: Expression | undefined;
        let end: Expression | undefined;
        if (!this.at("{")) {
          pattern = this.expression();
          if (this.accept(",")) end = this.expression();
        }
        let action: Statement;
        if (this.at("{")) action = this.block();
        else {
          if (!this.at("\n") && !this.at(";") && !this.ended()) throw new ProgramError(`expected rule separator at byte ${this.token.offset}`);
          this.instruction();
          action = { kind: "print", formatted: false, args: [] };
          if (this.options.locations) this.locations.set(action, line);
        }
        program.rules.push({ ...(pattern ? { pattern } : {}), ...(end ? { end } : {}), action });
      }
      this.separators();
    }
    for (const call of this.calls) {
      this.budget?.step();
      const definition = program.functions.get(call.expression.name);
      if (Object.hasOwn(this.arities, call.expression.name) && !portableFunctions.has(call.expression.name)) this.extension(call.expression.name);
      if ((call.expression.name === "match" && call.expression.args.length > 2) || (call.expression.name === "split" && call.expression.args.length > 3) || (call.expression.name === "close" && call.expression.args.length > 1)) this.extension(`${call.expression.name} optional arguments`);
      const arity = Object.hasOwn(this.arities, call.expression.name) ? this.arities[call.expression.name] : definition ? [0, definition.parameters.length] : undefined;
      if (!arity) continue;
      if (call.expression.args.length < arity[0]! || call.expression.args.length > arity[1]!) throw new ProgramError(`invalid argument count for '${call.expression.name}'`);
      if ((call.expression.name === "split" || call.expression.name === "patsplit") && ((call.expression.args[1]?.kind !== "variable" && call.expression.args[1]?.kind !== "array") || (call.expression.args[3] && call.expression.args[3].kind !== "variable" && call.expression.args[3].kind !== "array"))) throw new ProgramError("split requires an array variable as its second argument");
      if (call.expression.name === "match" && call.expression.args[2] && call.expression.args[2].kind !== "variable" && call.expression.args[2].kind !== "array") throw new ProgramError("match requires an array variable as its third argument");
      if ((call.expression.name === "asort" || call.expression.name === "asorti") && call.expression.args.slice(0, 2).some(arg => arg.kind !== "variable" && arg.kind !== "array")) throw new ProgramError("asort/asorti requires array variables");
      if ((call.expression.name === "sub" || call.expression.name === "gsub") && call.expression.args[2] && !isLvalue(call.expression.args[2])) throw new ProgramError("sub/gsub target must be assignable");
      if (call.expression.name === "sprintf" && call.expression.args[0]?.kind === "string") validateFormat(call.expression.args[0].value);
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const call of this.calls) {
        this.budget?.step();
        const callee = program.functions.get(call.expression.name);
        const owner = call.owner ? program.functions.get(call.owner) : undefined;
        if (!callee || !owner) continue;
        callee.parameters.forEach((parameter, index) => {
          this.budget?.step();
          const argument = call.expression.args[index];
          if (callee.arrays.has(parameter) && argument?.kind === "variable" && !owner.arrays.has(argument.name)) { owner.arrays.add(argument.name); changed = true; }
        });
      }
    }
    if (this.globals.has("SYMTAB")) Object.assign(program, { globals: this.globals });
    return program;
  }

  private block(): Statement {
    this.instruction();
    const line = this.token.line;
    this.expect("{");
    const body: Statement[] = [];
    this.separators();
    while (!this.at("}")) {
      if (this.token.kind === "end") throw new ProgramError("unterminated action block");
      const statement = this.statement(); body.push(statement);
      if (["expression", "print", "flow", "delete"].includes(statement.kind) && !this.at(";") && !this.at("\n") && !this.at("}")) throw new ProgramError(`expected statement separator at byte ${this.token.offset}`);
      this.separators();
    }
    this.expect("}");
    const node: Statement = { kind: "block", body };
    if (this.options.locations) this.locations.set(node, line);
    return node;
  }

  private body(): Statement { this.newlines(); return this.statement(); }
  private condition(): Expression { this.expect("("); this.newlines(); const expression = this.expression(); this.newlines(); this.expect(")"); return expression; }

  private statement(): Statement {
    const line = this.token.line;
    const node = this.parseStatement();
    if (this.options.locations) this.locations.set(node, line);
    return node;
  }

  private parseStatement(): Statement {
    if (this.at("{")) return this.block();
    this.instruction();
    if (this.at(";") || this.at("\n")) { this.advance(); return { kind: "block", body: [] }; }
    if (this.accept("if")) {
      const condition = this.condition(); const yes = this.body();
      this.separators();
      const no = this.accept("else") ? this.body() : undefined;
      return { kind: "if", condition, yes, ...(no ? { no } : {}) };
    }
    if (this.accept("switch")) {
      this.extension("switch");
      const value = this.condition(); this.newlines(); this.expect("{"); this.separators();
      const cases: Extract<Statement, { kind: "switch" }>["cases"] = [];
      this.switchDepth++;
      while (!this.at("}")) {
        this.instruction();
        let label: Expression | undefined;
        if (this.accept("case")) label = this.expression();
        else { this.expect("default"); if (cases.some(entry => !entry.value)) throw new ProgramError("duplicate default"); }
        this.expect(":"); this.separators();
        const body: Statement[] = [];
        while (!this.at("case") && !this.at("default") && !this.at("}")) { body.push(this.statement()); this.separators(); }
        cases.push({ ...(label ? { value: label } : {}), body });
      }
      this.expect("}"); this.switchDepth--;
      return { kind: "switch", value, cases };
    }
    if (this.accept("while")) {
      const condition = this.condition(); this.loopDepth++;
      const body = this.body(); this.loopDepth--;
      return { kind: "while", condition, body };
    }
    if (this.accept("do")) {
      this.loopDepth++; const body = this.body(); this.loopDepth--;
      this.separators(); this.expect("while"); const condition = this.condition();
      return { kind: "do", condition, body };
    }
    if (this.accept("for")) {
      this.expect("("); this.newlines();
      const initial = this.at(";") ? undefined : this.expression();
      if (initial?.kind === "binary" && initial.operator === "in" && this.accept(")")) {
        if (initial.left.kind !== "variable" || initial.right.kind !== "variable" && initial.right.kind !== "array") throw new ProgramError("for-in requires variable and array names");
        this.arrays.add(initial.right.name); this.loopDepth++;
        const body = this.body(); this.loopDepth--;
        return { kind: "foreach", variable: initial.left.name, array: initial.right, body };
      }
      this.expect(";"); this.newlines();
      const condition = this.at(";") ? undefined : this.expression();
      this.expect(";"); this.newlines();
      const update = this.at(")") ? undefined : this.expression();
      this.expect(")"); this.loopDepth++; const body = this.body(); this.loopDepth--;
      return { kind: "for", ...(initial ? { initial } : {}), ...(condition ? { condition } : {}), ...(update ? { update } : {}), body };
    }
    if (this.token.kind === "name" && ["break", "continue", "next", "nextfile", "return", "exit"].includes(this.token.text)) {
      const flow = this.advance().text as Extract<Statement, { kind: "flow" }>["flow"];
      if ((flow === "break" ? !this.loopDepth && !this.switchDepth : flow === "continue" && !this.loopDepth)) throw new ProgramError(`${flow} outside a loop`);
      if (flow === "return" && !this.currentFunction) throw new ProgramError("return outside a function");
      if ((flow === "next" || flow === "nextfile") && this.phase !== "record" && !(flow === "nextfile" && this.phase === "BEGINFILE")) throw new ProgramError(`${flow} is not allowed in ${this.phase}`);
      const argument = (flow === "return" || flow === "exit") && ![";", "\n", "}"].some(token => this.at(token)) && !this.ended() ? this.expression() : undefined;
      return { kind: "flow", flow, ...(argument ? { value: argument } : {}) };
    }
    if (this.accept("delete")) {
      const target = this.expression(16);
      if (target.kind !== "variable" && target.kind !== "array") throw new ProgramError("delete requires an array or array element");
      this.arrays.add(target.name); return { kind: "delete", target };
    }
    if (this.at("print") || this.at("printf")) {
      const formatted = this.advance().text === "printf";
      const args: Expression[] = [];
      if (![";", "\n", "}", ">", ">>", "|", "|&"].some(token => this.at(token)) && this.token.kind !== "end") {
        do { args.push(this.expression(0, true)); } while (this.accept(",") && (this.newlines(), true));
      }
      if (args.length === 1 && args[0]?.kind === "tuple") args.splice(0, 1, ...args[0].items);
      if (formatted && !args.length) throw new ProgramError("printf requires a format");
      if (formatted && args[0]?.kind === "string") validateFormat(args[0].value);
      let redirect: Extract<Statement, { kind: "print" }>["redirect"];
      if (this.at(">") || this.at(">>")) { const append = this.advance().text === ">>"; redirect = { append, destination: this.expression() }; }
      if (this.at("|") || this.at("|&")) { const coprocess = this.advance().text === "|&"; redirect = { append: false, pipe: true, coprocess, destination: this.expression() }; }
      return { kind: "print", formatted, args, ...(redirect ? { redirect } : {}) };
    }
    return { kind: "expression", expression: this.expression() };
  }

  private expression(minimum = 0, print = false): Expression {
    let left = this.prefix();
    while (true) {
      const token = this.token.kind === "operator" || this.token.kind === "name" ? this.token.text : "";
      if (token === "[" && (left.kind === "array" || left.kind === "variable")) {
        if (left.kind === "array") this.extension("nested arrays");
        this.instruction();
        this.advance(); const indexes: Expression[] = [];
        do { this.newlines(); indexes.push(this.expression()); } while (this.accept(","));
        this.newlines(); this.expect("]");
        left = { kind: "array", name: left.name, indexes, parent: left }; continue;
      }
      if ((token === "++" || token === "--") && minimum <= 15 && isLvalue(left)) {
        this.instruction();
        this.advance(); if (!isLvalue(left)) throw new ProgramError("increment requires an assignable expression");
        left = { kind: "unary", operator: token, operand: left, postfix: true }; continue;
      }
      if (token === "?" && minimum <= 2) {
        this.instruction();
        this.advance(); const yes = this.expression(); this.expect(":"); const no = this.expression(2, print);
        left = { kind: "conditional", condition: left, yes, no }; continue;
      }
      if (print && (token === ">" || token === ">>" || token === "|" || token === "|&")) break;
      if ((token === "|" || token === "|&") && minimum <= 7) {
        this.advance();
        if (!this.at("getline")) throw new ProgramError("expected getline after command pipe");
        const read = this.prefix();
        if (read.kind !== "getline" || read.file) throw new ProgramError("invalid command pipe getline");
        left = Object.assign(read, { pipe: left, coprocess: token === "|&" }); continue;
      }
      const precedence = Object.hasOwn(precedences, token) ? precedences[token] : undefined;
      if (precedence !== undefined) {
        if (precedence < minimum) break;
        this.instruction();
        this.advance(); this.newlines();
        const right = this.expression(precedence === 1 || token === "^" ? precedence : precedence + 1, print);
        if (precedence === 1 && !isLvalue(left)) throw new ProgramError("assignment requires an assignable expression");
        if (token === "in") {
          if (right.kind !== "variable" && right.kind !== "array") throw new ProgramError("right operand of 'in' must be an array name");
          this.arrays.add(right.name);
        }
        left = { kind: "binary", operator: token, left, right }; continue;
      }
      const concatenates = token === "@" || this.token.kind === "number" || this.token.kind === "string" || this.token.kind === "name" && !reserved.has(token) && token !== "in" || token === "$" || token === "(" || token === "!" || token === "++" || token === "--";
      if (concatenates && minimum <= 8) {
        this.instruction();
        left = { kind: "binary", operator: "concat", left, right: this.expression(9, print) }; continue;
      }
      break;
    }
    return left;
  }

  private prefix(): Expression {
    this.instruction();
    const token = this.token;
    if (this.accept("@")) {
      this.extension("indirect function calls");
      const name = this.name(); this.expect("("); this.newlines();
      const args: Expression[] = [];
      if (!this.at(")")) do { this.newlines(); args.push(this.expression()); } while (this.accept(","));
      this.newlines(); this.expect(")");
      return { kind: "call", name, args, indirect: true };
    }
    if (this.accept("getline")) {
      let target: Expression | undefined;
      if (this.token.kind === "name" && !reserved.has(this.token.text) || this.at("$")) {
        target = this.prefix();
        if (!isLvalue(target)) throw new ProgramError("getline requires an assignable target");
      }
      return { kind: "getline", ...(target ? { target } : {}), ...(this.accept("<") ? { file: this.expression(8) } : {}) };
    }
    if (token.kind === "number") {
      if (!this.options.compatibility && token.text.length > 1 && token.text.startsWith("0") && [...token.text].every(c => "01234567".includes(c))) this.extension("octal constants");
      this.advance(); return { kind: "number", value: !this.options.compatibility && token.text.startsWith("0") ? strtonum(token.text) : Number(token.text) };
    }
    if (token.kind === "string") { this.advance(); return { kind: "string", value: token.text }; }
    if (token.text === "/" || token.text === "/=") {
      const pattern = this.lexer.regex(token.text === "/=" ? "=" : ""); const source = this.lexer.regexSource; this.token = this.lexer.next(); return { kind: "regex", pattern, source };
    }
    if (["+", "-", "!", "++", "--"].includes(token.text)) {
      this.advance(); const operand = this.expression(token.text.length === 2 ? 13 : 11);
      if (token.text.length === 2 && !isLvalue(operand)) throw new ProgramError("increment requires an assignable expression");
      return { kind: "unary", operator: token.text, operand, postfix: false };
    }
    if (this.accept("$")) return { kind: "field", index: this.expression(16) };
    if (this.accept("(")) {
      this.newlines();
      const items = [this.expression()];
      while (this.accept(",")) { this.newlines(); items.push(this.expression()); }
      this.newlines(); this.expect(")");
      return items.length === 1 ? items[0]! : { kind: "tuple", items };
    }
    if (token.kind === "name") {
      const name = this.name();
      if (extensionVariables.has(name) && (this.options.lint || this.options.compatibility && name === "IGNORECASE")) this.warnings.add(`${name} is a GNU awk extension`);
      // Built-ins allow whitespace before arguments; user function calls require adjacency.
      if ((Object.hasOwn(this.arities, name) || this.token.offset === token.offset + token.text.length) && this.accept("(")) {
        this.newlines();
        const args: Expression[] = [];
        if (!this.at(")")) do { this.newlines(); args.push(this.expression()); } while (this.accept(","));
        this.newlines(); this.expect(")");
        const expression: Extract<Expression, { kind: "call" }> = { kind: "call", name, args };
        this.calls.push({ expression, owner: this.currentFunction });
        if ((name === "split" || name === "patsplit") && args[1]?.kind === "variable") this.arrays.add(args[1].name);
        if ((name === "split" || name === "patsplit") && args[3]?.kind === "variable") this.arrays.add(args[3].name);
        if (name === "match" && args[2]?.kind === "variable") this.arrays.add(args[2].name);
        if (name === "asort" || name === "asorti") for (const arg of args.slice(0, 2)) if (arg.kind === "variable") this.arrays.add(arg.name);
        return expression;
      }
      if (name !== "length" && Object.hasOwn(this.arities, name)) throw new ProgramError(`reserved variable '${name}'`);
      if (name !== "length" && !this.parameters.has(name)) this.globals.add(name);
      if (this.accept("[")) {
        const indexes: Expression[] = [];
        do { this.newlines(); indexes.push(this.expression()); } while (this.accept(","));
        this.newlines(); this.expect("]"); this.arrays.add(name);
        return { kind: "array", name, indexes };
      }
      if (name === "length") {
        const expression: Extract<Expression, { kind: "call" }> = { kind: "call", name, args: [] };
        this.calls.push({ expression, owner: this.currentFunction }); return expression;
      }
      return { kind: "variable", name };
    }
    throw new ProgramError(`unsupported expression '${token.text}' at byte ${token.offset}`);
  }
}
