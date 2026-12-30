export interface SourceLocation {
  file: string;
  offset: number;
  line: number;
  column: number;
}

export interface Diagnostic {
  severity: "warning" | "error";
  message: string;
  location: SourceLocation;
}

interface Node { location: SourceLocation }
export interface Argument { name?: string; value: Expression }
export interface Parameter { name: string; value?: Expression }
export interface Binding { name: string; value: Expression }

export type Expression = Node & (
  | { kind: "literal"; value: number | string | boolean | undefined }
  | { kind: "identifier"; name: string }
  | { kind: "vector"; elements: Expression[] }
  | { kind: "range"; start: Expression; step?: Expression; end: Expression }
  | { kind: "unary"; operator: string; operand: Expression }
  | { kind: "binary"; operator: string; left: Expression; right: Expression }
  | { kind: "conditional"; condition: Expression; then: Expression; otherwise: Expression }
  | { kind: "invoke"; callee: Expression; arguments: Argument[] }
  | { kind: "index"; target: Expression; index: Expression }
  | { kind: "member"; target: Expression; name: string }
  | { kind: "function"; parameters: Parameter[]; body: Expression }
  | { kind: "let"; bindings: Binding[]; body: Expression }
  | { kind: "prefix"; name: "echo" | "assert"; arguments: Argument[]; body?: Expression }
  | { kind: "for"; bindings: Binding[]; body: Expression }
  | { kind: "forC"; bindings: Binding[]; condition: Expression; updates: Binding[]; body: Expression }
  | { kind: "if"; condition: Expression; then: Expression; otherwise?: Expression }
  | { kind: "each"; body: Expression }
);

export type Statement = Node & (
  | { kind: "empty" }
  | { kind: "block"; statements: Statement[] }
  | { kind: "assignment"; name: string; value: Expression }
  | { kind: "function"; name: string; parameters: Parameter[]; body: Expression }
  | { kind: "module"; name: string; parameters: Parameter[]; body: Statement }
  | { kind: "include" | "use"; path: string }
  | { kind: "if"; condition: Expression; then: Statement; otherwise?: Statement }
  | { kind: "call"; name: string; arguments: Argument[]; children: Statement[]; modifiers: string[] }
);

export class ScadSyntaxError extends Error {
  constructor(message: string, readonly location: SourceLocation) {
    super(`${location.file}:${location.line}:${location.column}: ${message}`);
    this.name = "ScadSyntaxError";
  }
}
