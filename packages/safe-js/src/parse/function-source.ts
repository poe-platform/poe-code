import type { ClassNode, DynamicFunctionKind, FunctionDeclaration, FunctionNode, ParseResult, TemplateLiteral } from "./parser.js";

export type FunctionSource = {
  readonly text: string;
  readonly start: number;
  readonly end: number;
};

export const functionSources = new WeakMap<FunctionNode | ClassNode, FunctionSource>();
export const templateSources = new WeakMap<TemplateLiteral, string>();
export const functionStrictness = new WeakMap<FunctionNode, boolean>();
/** Eval-root declarations are instantiated before statement execution. */
export const evalFunctionDeclarations = new WeakSet<FunctionDeclaration>();

export type EvalSourceContext = {
  strict: boolean;
  newTarget: boolean;
  superProperty: boolean;
  superCall: boolean;
  arguments: boolean;
  privateNames: string[];
};

export type DynamicSource = {
  body: string;
  nodes: Map<number, ParseResult>;
} & ({kind: DynamicFunctionKind; parameters: string} | {kind: "eval"; context: EvalSourceContext; strict: boolean} | {kind: "module" | "source-module"; parameters: ""});

export const dynamicSourceRecords = new WeakSet<object>();
// Built-in programs share interpreter frames, but their code belongs to the
// engine. Change the registered id whenever the program's syntax tree changes.
export const builtinSources = new Map<string, DynamicSource>();
export const builtinSourceNames = new WeakMap<object, string>();
export const dynamicNodeSources = new WeakMap<object, DynamicSource>();
export const dynamicValueSources = new WeakMap<object, DynamicSource>();
