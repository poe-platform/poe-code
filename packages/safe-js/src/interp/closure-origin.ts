import type { ArrowFunctionExpression, FunctionDeclaration, FunctionExpression, ParseResult } from "../parse.js";
import type { AsyncEvaluationContext } from "./async.js";
import type { Scope } from "./scope.js";
import type { SandboxClosure, SandboxGenerator, SandboxValue } from "./values.js";
import { dynamicNodeSources, dynamicValueSources } from "../parse/function-source.js";
import { getSandboxPrototype } from "./object-model.js";
import { registerFunctionRealm } from "./function-realm.js";
import { getIntrinsicRealmIdentity } from "./intrinsics.js";

export type ClosureOrigin = {
  node: ArrowFunctionExpression | FunctionDeclaration | FunctionExpression;
  scope: Scope;
  environment?: AsyncEvaluationContext["functionEnvironment"];
  sourceReference?: AsyncEvaluationContext["sourceReference"];
};

const origins = new WeakMap<object, ClosureOrigin>();

export type GeneratorOrigin = Omit<ClosureOrigin, "node"> & {
  node: ParseResult;
  syncFrame?: {stack: string[]; callee?: SandboxClosure; parameters?: {args: readonly SandboxValue[]; index: number; rest?: SandboxValue[]; initialize?: true}};
  checkpoint?: true;
  joinedAwait?: import("./values.js").SandboxPromise;
  executionRoot?: {strict?: boolean; script?: true; moduleInstantiated?: boolean; entryPointArgs?: number};
  realmIdentity?: object;
  signal?: AbortSignal;
  resultPrototype?: object | null;
  asyncFunction?: boolean;
  awaitPhase?: "await" | "yield" | "return" | "resume-return";
  closureScope: Scope;
  suspendedScope?: Scope;
  blockScopes?: ReadonlyMap<number, Scope>;
  statementCompletions?: AsyncEvaluationContext["statementCompletions"];
  finallyCompletions?: AsyncEvaluationContext["finallyCompletions"];
  completedNode?: AsyncEvaluationContext["restoredCompletedNode"];
  expressionStates?: AsyncEvaluationContext["generatorExpressionStates"];
  returnResolution?: {value: SandboxValue; lookup?: {value?: SandboxValue; depth?: number}} | {resolve: SandboxClosure; frame: import("./reflection-frame.js").ReflectionFrame};
};
const generatorOrigins = new WeakMap<object, GeneratorOrigin>();
export const generatorExecutionContexts = new WeakMap<SandboxGenerator, AsyncEvaluationContext>();
// Retention accounting must not depend on mutable exported origin metadata.
const generatorSourceReferences = new WeakMap<object, NonNullable<AsyncEvaluationContext["sourceReference"]>>();
const readSourceReference: typeof generatorSourceReferences.get = WeakMap.prototype.get.bind(generatorSourceReferences);
const saveSourceReference: typeof generatorSourceReferences.set = WeakMap.prototype.set.bind(generatorSourceReferences);

export function getGeneratorSourceReference(value: object): AsyncEvaluationContext["sourceReference"] {
  return readSourceReference(value);
}


export function registerClosureOrigin(closure: SandboxClosure, node: ClosureOrigin["node"], context: AsyncEvaluationContext): void {
  registerFunctionRealm(closure, context.budget);
  origins.set(closure, { node, scope: context.scope, environment: context.functionEnvironment, sourceReference: context.sourceReference });
  const source = dynamicNodeSources.get(node);
  if (source !== undefined) dynamicValueSources.set(closure, source);
}

export function getClosureOrigin(value: object): ClosureOrigin | undefined {
  return origins.get(value);
}

export function registerGeneratorOrigin(generator: SandboxGenerator, node: GeneratorOrigin["node"], scope: Scope, context: AsyncEvaluationContext): GeneratorOrigin {
  const prototype = getSandboxPrototype({}, context.budget);
  const origin = { node, scope, closureScope: context.scope, environment: context.functionEnvironment, signal: context.signal,
    realmIdentity: prototype === null ? undefined : getIntrinsicRealmIdentity(prototype),
    ...(generator.async === true && "generator" in node && node.generator && node.async
      ? {resultPrototype: getSandboxPrototype({}, context.budget)} : {}) };
  generatorOrigins.set(generator, origin);
  generatorExecutionContexts.set(generator, context);
  if (context.sourceReference !== undefined) saveSourceReference(generator, context.sourceReference);
  const source = dynamicNodeSources.get(node);
  if (source !== undefined) dynamicValueSources.set(generator, source);
  return origin;
}

export function getGeneratorOrigin(value: object): GeneratorOrigin | undefined {
  return generatorOrigins.get(value);
}
