import type { Argument, Expression, Parameter, Statement } from "./ast.js";
import { GeometryBudget, type GeometryOptions } from "./geometry-budget.js";
import { Lexer } from "./lexer.js";

export interface AstOptions extends Pick<GeometryOptions, "signal" | "maxOperations"> {
  maxOutputBytes?: number;
}

function *encode(statements: readonly Statement[], options: AstOptions, budget: GeometryBudget): Generator<void, string> {
  const maximum = options.maxOutputBytes ?? 128 * 1024 * 1024;
  if (!Number.isSafeInteger(maximum) || maximum < 0) throw new RangeError("maxOutputBytes must be a nonnegative safe integer");
  const encoder = new TextEncoder(), parts: string[] = [];
  let total = 0;
  function write(text: string): void {
    if (text.length > maximum - total) throw new RangeError("output byte limit exceeded");
    total += encoder.encode(text).length;
    if (total > maximum) throw new RangeError("output byte limit exceeded");
    parts.push(text);
  }
  function *identifier(name: string): Generator<void> {
    if (budget.step(name.length + 1)) yield;
    const lexer = new Lexer(name, "<ast>"), token = lexer.next();
    if (token.kind !== "identifier" || token.text !== name || lexer.next().kind !== "eof") throw new TypeError("Invalid AST identifier");
    write(name);
  }
  function *string(text: string): Generator<void> {
    write('"');
    let chunk = "";
    for (const character of text) {
      const code = character.codePointAt(0)!;
      if (code === 0 || code >= 0xd800 && code <= 0xdfff) throw new TypeError("AST export cannot represent string character U+" + code.toString(16).toUpperCase().padStart(4, "0"));
      chunk += character === '"' || character === "\\" ? "\\" + character : code < 32 ? "\\u" + code.toString(16).padStart(4, "0") : character;
      if (chunk.length >= 4096) { write(chunk); chunk = ""; }
      if (budget.step()) yield;
    }
    write(chunk + '"');
  }
  function *argumentsList(items: readonly (Argument | Parameter)[], depth: number): Generator<void> {
    for (let i = 0; i < items.length; i++) {
      if (budget.step()) yield;
      if (i) write(", ");
      const item = items[i]!;
      if (item.name !== undefined) { yield* identifier(item.name); if (item.value !== undefined) write(" = "); }
      if (item.value !== undefined) yield* expression(item.value, depth + 1);
    }
  }
  function *expression(item: Expression, depth: number): Generator<void> {
    if (depth > 256) throw new RangeError("AST export nesting limit exceeded");
    if (budget.step()) yield;
    switch (item.kind) {
      case "literal":
        if (typeof item.value === "string") yield* string(item.value);
        else if (typeof item.value === "number") write(Number.isNaN(item.value) ? "(0/0)" : !Number.isFinite(item.value) ? item.value < 0 ? "(-1/0)" : "(1/0)" : Object.is(item.value, -0) ? "-0" : String(item.value));
        else write(item.value === undefined ? "undef" : String(item.value));
        break;
      case "identifier": yield* identifier(item.name); break;
      case "vector":
        write("[");
        for (let i = 0; i < item.elements.length; i++) { if (i) write(", "); yield* expression(item.elements[i]!, depth + 1); }
        write("]"); break;
      case "range":
        write("["); yield* expression(item.start, depth + 1); write(" : ");
        if (item.step) { yield* expression(item.step, depth + 1); write(" : "); }
        yield* expression(item.end, depth + 1); write("]"); break;
      case "unary":
        if (!["+", "-", "!", "~"].includes(item.operator)) throw new TypeError("Invalid AST unary operator");
        write("(" + item.operator); yield* expression(item.operand, depth + 1); write(")"); break;
      case "binary":
        if (!["||", "&&", "==", "!=", "<", "<=", ">", ">=", "|", "&", "<<", ">>", "+", "-", "*", "/", "%", "^"].includes(item.operator)) throw new TypeError("Invalid AST binary operator");
        write("("); yield* expression(item.left, depth + 1); write(" " + item.operator + " "); yield* expression(item.right, depth + 1); write(")"); break;
      case "conditional":
        write("("); yield* expression(item.condition, depth + 1); write(" ? "); yield* expression(item.then, depth + 1); write(" : "); yield* expression(item.otherwise, depth + 1); write(")"); break;
      case "invoke":
        write("("); yield* expression(item.callee, depth + 1); write(")("); yield* argumentsList(item.arguments, depth); write(")"); break;
      case "index":
        write("("); yield* expression(item.target, depth + 1); write(")["); yield* expression(item.index, depth + 1); write("]"); break;
      case "member":
        write("("); yield* expression(item.target, depth + 1); write(")."); yield* identifier(item.name); break;
      case "function":
        write("(function("); yield* argumentsList(item.parameters, depth); write(") "); yield* expression(item.body, depth + 1); write(")"); break;
      case "let": case "for": case "forC":
        write("(" + (item.kind === "forC" ? "for" : item.kind) + "("); yield* argumentsList(item.bindings, depth);
        if (item.kind === "forC") { write("; "); yield* expression(item.condition, depth + 1); write("; "); yield* argumentsList(item.updates, depth); }
        write(") "); yield* expression(item.body, depth + 1); write(")"); break;
      case "prefix":
        if (item.name !== "echo" && item.name !== "assert") throw new TypeError("Invalid AST prefix");
        write("(" + item.name + "("); yield* argumentsList(item.arguments, depth); write(")");
        if (item.body) { write(" "); yield* expression(item.body, depth + 1); }
        write(")"); break;
      case "if":
        write("(if("); yield* expression(item.condition, depth + 1); write(") "); yield* expression(item.then, depth + 1);
        if (item.otherwise) { write(" else "); yield* expression(item.otherwise, depth + 1); }
        write(")"); break;
      case "each": write("(each "); yield* expression(item.body, depth + 1); write(")"); break;
    }
  }
  function *statement(item: Statement, depth: number, indent: number): Generator<void> {
    if (depth > 256) throw new RangeError("AST export nesting limit exceeded");
    if (budget.step()) yield;
    switch (item.kind) {
      case "empty": write(";\n"); break;
      case "block":
        write("{\n");
        for (const child of item.statements) { write("\t".repeat(indent + 1)); yield* statement(child, depth + 1, indent + 1); }
        write("\t".repeat(indent) + "}\n"); break;
      case "assignment":
        yield* identifier(item.name); write(" = "); yield* expression(item.value, 0); write(";\n"); break;
      case "function": case "module":
        write(item.kind + " "); yield* identifier(item.name); write("("); yield* argumentsList(item.parameters, 0); write(") ");
        if (item.kind === "function") { write("= "); yield* expression(item.body, 0); write(";\n"); }
        else yield* statement(item.body, depth + 1, indent);
        break;
      case "include": case "use":
        if (budget.step(item.path.length + 1)) yield;
        if (item.path.includes(">") || item.path.includes("\0")) throw new TypeError("Invalid AST library path");
        write(item.kind + " <" + item.path + ">\n"); break;
      case "if":
        write("if("); yield* expression(item.condition, 0); write(") "); yield* statement(item.then, depth + 1, indent);
        if (item.otherwise) { write("\t".repeat(indent) + "else "); yield* statement(item.otherwise, depth + 1, indent); }
        break;
      case "call":
        for (const modifier of item.modifiers) {
          if (budget.step()) yield;
          if (!["!", "#", "%", "*"].includes(modifier)) throw new TypeError("Invalid AST modifier");
          write(modifier);
        }
        yield* identifier(item.name); write("("); yield* argumentsList(item.arguments, 0); write(")");
        if (!item.children.length) write(";\n");
        else if (item.children.length === 1) { write(" "); yield* statement(item.children[0]!, depth + 1, indent); }
        else {
          write(" {\n");
          for (const child of item.children) { write("\t".repeat(indent + 1)); yield* statement(child, depth + 1, indent + 1); }
          write("\t".repeat(indent) + "}\n");
        }
        break;
    }
  }
  for (const item of statements) yield* statement(item, 0, 0);
  return parts.join("");
}

/** Serialize parsed syntax without evaluating expressions or opening referenced files. */
export async function exportAst(statements: readonly Statement[], options: AstOptions = {}): Promise<string> {
  const budget = new GeometryBudget(options), execution = encode(statements, options, budget);
  try {
    for (;;) {
      options.signal?.throwIfAborted();
      const step = execution.next();
      if (step.done) return step.value;
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
  } finally { execution.return(""); }
}
