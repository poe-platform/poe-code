import { createExecutionRoot } from "./execution-root.js";
import { compactDynamicNodes } from "./compact-module-ast.js";
import { SandboxError, type CompileOwner } from "../interp/budget.js";
import { parseExecutableModule, parseSourceModule, parseDynamicFunction, parseEvalScript, type EvalParseContext, type DynamicFunctionKind, type DynamicCompilationProgress, type ParseResult, type Module } from "./parser.js";

import { dynamicNodeSources, dynamicSourceRecords, type DynamicSource } from "./function-source.js";
export type { DynamicSource, EvalSourceContext } from "./function-source.js";

export function createModuleSource(body: string, owner?: CompileOwner, admittedSource = false) {
  const limit = owner?.budget.limits.stringLength;
  if (!admittedSource && limit !== undefined && body.length > limit)
    throw new SandboxError({ budget: "stringLength", current: body.length, limit });
  if (owner !== undefined) for (let index = 0; index < body.length; index++) owner.budget.visitNode();
  const node = parseExecutableModule(body, "<snapshot module>", owner, undefined, undefined, admittedSource);
  return {node, source: registerModuleSource(node, body)};
}

export function registerModuleSource(node: Module, body: string): DynamicSource {
  const source: DynamicSource = { kind: "module", parameters: "", body, nodes: new Map() };
  registerDynamicSource(node, source);
  registerExecutionRoot(node, source);
  return source;
}

export function createSourceModule(body: string, owner?: CompileOwner, filename = "<snapshot source module>",
  parsed?: ReturnType<typeof parseSourceModule>, admittedSource = false) {
  parsed ??= parseSourceModule(body, filename, owner, {sharedPositions: true, compactAst: true, admittedSource});
  const source: DynamicSource = {kind: "source-module", parameters: "", body, nodes: new Map()};
  const nodes = compactDynamicNodes(parsed.module, source);
  if (nodes !== undefined) {
    source.nodes = nodes;
    dynamicSourceRecords.add(source);
  } else registerDynamicSource(parsed.module, source);
  const node = registerExecutionRoot(parsed.module, source);
  return {...parsed, node, source};
}

export function createDynamicSource(kind: DynamicFunctionKind, parameters: string, body: string, owner?: CompileOwner, progress?: DynamicCompilationProgress, admittedSource = false) {
  const node = parseDynamicFunction(kind, parameters, body, owner, progress, admittedSource);
  const source: DynamicSource = {kind, parameters, body, nodes: new Map()};
  registerDynamicSource(node, source);
  return {node, source};
}

export function createEvalSource(body: string,
  context: Omit<EvalParseContext, "privateNames"> & {privateNames?: Iterable<string>}, owner?: CompileOwner, filename?: string,
  options: {compactAst?: boolean; progress?: DynamicCompilationProgress; admittedSource?: boolean} = {}) {
  const evalContext = {
    strict: context.strict === true, newTarget: context.newTarget === true,
    superProperty: context.superProperty === true, superCall: context.superCall === true,
    arguments: context.arguments !== false, privateNames: [...(context.privateNames ?? [])]
  };
  const parsed = parseEvalScript(body, {...evalContext, privateNames: new Set(evalContext.privateNames)}, owner, filename, options);
  const source: DynamicSource = {kind: "eval", body, nodes: new Map(), context: evalContext, strict: parsed.strict};
  const nodes = options.compactAst ? compactDynamicNodes(parsed.node, source) : undefined;
  if (nodes) {
    source.nodes = nodes;
    dynamicSourceRecords.add(source);
  } else registerDynamicSource(parsed.node, source);
  registerExecutionRoot(parsed.node, source);
  return {...parsed, source};
}

function registerExecutionRoot(module: Module, source: DynamicSource) {
  const node = createExecutionRoot(module);
  source.nodes.set(0, node);
  dynamicNodeSources.set(node, source);
  return node;
}

function registerDynamicSource(node: unknown, source: DynamicSource): void {
  const seen = new Set<object>();
  const pending: unknown[] = [node];
  while (pending.length > 0) {
    const value = pending.pop();
    if (value === null || typeof value !== "object" || seen.has(value)) continue;
    seen.add(value);
    if ("nodeId" in value && typeof value.nodeId === "number" && "type" in value && value.type !== "Module") {
      source.nodes.set(value.nodeId, value as ParseResult);
      dynamicNodeSources.set(value, source);
    }
    if (Array.isArray(value)) {
      for (const child of value) pending.push(child);
    } else {
      for (const [key, child] of Object.entries(value)) if (key !== "span") pending.push(child);
    }
  }
  dynamicSourceRecords.add(source);
}
