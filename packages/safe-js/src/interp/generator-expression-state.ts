import {mapSavedCall, type SavedCall} from "./iterator-consumer-state.js";
import type {PrimitiveConversionState} from "./string-coercion.js";
import type { SandboxValue } from "./values.js";
import type { BindingLookupState, Scope } from "./scope.js";
import type { CompletionResult } from "./exceptions.js";
import type { SandboxIterator, IteratorSnapshot, IteratorAwaitState, IteratorAcquisition } from "./iteration.js";

export type BinaryConversionState<T = SandboxValue> = {
  right?: T; phase?: "left" | "right" | "compute"; value?: T; index?: number; conversion?: PrimitiveConversionState<T>; call?: SavedCall<T>;
};
export function mapBinaryConversionState<T, U>(state: BinaryConversionState<T>, map: (value: T, field?: "construction") => U): BinaryConversionState<U> {
  return state.phase === undefined ? {} : {phase: state.phase, right: map(state.right!),
    ...(state.phase !== "left" ? {value: map(state.value!)} : {}),
    ...(state.index === undefined ? {} : {index: state.index}),
    ...(state.conversion === undefined ? {} : {conversion: {...state.conversion, hook: map(state.conversion.hook),property: state.conversion.property === undefined ? undefined : map(state.conversion.property)}}),
    ...(state.call === undefined ? {} : {call: mapSavedCall(state.call, map)})};
}

export type GeneratorExpressionState<T = SandboxValue, S = Scope, I = SandboxIterator | IteratorSnapshot> =
  | {kind: "bigint-literal"; index: number}
  | {kind: "regex-literal"; index: number; parser: T}
  | ({kind: "binding"; phase: "resolve" | "has" | "get" | "delete"; frame?: T;
      referenceKind?: "binding" | "object" | "unresolvable"; referenceScope?: S; object?: T; withEnvironment?: boolean} & BindingLookupState<S, T>)
  | { kind: "update"; current: T; value?: T; phase?: "compute"; index?: number; conversion?: PrimitiveConversionState<T>; call?: SavedCall<T>; frame?: T;
      referenceKind: "binding" | "object" | "member"; referenceScope?: S; object?: T; property?: T; superReceiver?: T; privateName?: string }
  | { kind: "await"; value: T; frame: T; phase?: "yield" | "return" | "resume-return" }
  | { kind: "field"; value: T; frame: T }
  | { kind: "unary"; value: T; phase?: "compute"; index?: number; conversion?: PrimitiveConversionState<T>; call?: SavedCall<T> }
  | { kind: "class"; phase: "heritage" | "prototype" | "keys" | "key" | "static"; scope: S; parent: T; prototypeParent: T; keys: T[]; index: number; frame?: T; classValue?: T; initializerScope?: S; privateScope?: S }
  | { kind: "switch"; phase: "test" | "body"; index: number; statementIndex: number; value: T; scope: S }
  | { kind: "yield-delegate"; frame?: T; awaited?: T; property?: T; async: boolean; value: T; current: T; iterator: I; call?: {callee: T; thisValue: T; args: T; enter?: true; sourceReference?: T; frame?: T; consumer?: T; tail?: true; getter?: true; property?: T; proxyTarget?: T};
      phase?: "await" | "close" | "return" | "resume-return" | "read"; iteration?: T; read?: "done" | "value"; done?: boolean; awaitState?: IteratorAwaitState; completion?: {type:"normal"|"return"|"throw";value:T} }
  | ({ kind: "iterator-acquire"; value: T; async: boolean; call?: {callee: T; thisValue: T; args: T; enter?: true; sourceReference?: T; frame?: T; consumer?: T; property?: T; tail?: true} } & IteratorAcquisition<T>)
  | { kind: "spread"; value: T; values: T; iterator: I; phase?: "admit"; current?: T; iteration?: T; read?: "done" | "value"; call?: {callee: T; thisValue: T; args: T; enter?: true; sourceReference?: T; frame?: T; consumer?: T; tail?: true; getter?: true; proxyTarget?: T} }
  | { kind: "declaration"; index: number; value?: T; phase?: "sync" | "async"; property?: T; call?: SavedCall<T> }
  | { kind: "pattern-source"; value: T }
  | { kind: "object-spread"; value: T; keys: T[]; index: number; phase: "keys" | "admit" | "step" | "descriptor" | "get"; property?: T; call?: SavedCall<T> }
  | { kind: "object-rest"; value: T; target: T; keys: T[]; index: number; phase: "keys" | "admit" | "step" | "descriptor" | "get"; property?: T; call?: SavedCall<T> }
  | { kind: "object-pattern"; property?: T; call?: SavedCall<T>; conversion?: PrimitiveConversionState<T>; phase: "key" | "key-convert" | "key-admit" | "reference" | "value" | "binding"; index: number; excludedKeys: T[]; key: T; current: T; referenceObject?: T; referenceKey?: T; superReceiver?: T; privateName?: string; referenceScope?: S; referenceUnresolvable?: true }
  | { kind: "array-pattern"; phase: "reference" | "value" | "binding" | "close"; index: number; done: boolean; current: T; iterator: I; values?: T;
      iteration?: T; read?: "done" | "value";
      call?: {callee: T; thisValue: T; args: T; enter?: true; sourceReference?: T; frame?: T; consumer?: T; tail?: true; getter?: true; property?: T; proxyTarget?: T};
      closeProperty?: T; readProperty?: T;
      closeCompletion?: Omit<CompletionResult, "value" | "node" | "stackFrames" | "tailCall"> & {value: T; stackFrames?: string[]};
      referenceObject?: T; referenceKey?: T; superReceiver?: T; privateName?: string; referenceScope?: S; referenceUnresolvable?: true }
  | { kind: "for-of-array"; phase: "left" | "body"; values: T; current: T; index: number; scope: S }
  | { kind: "for-of-iterator"; phase: "left" | "body" | "next" | "close" | "read"; iteration?: T; read?: "done" | "value"; closeProperty?: T; readProperty?: T; awaitState?: IteratorAwaitState; frame?: T; awaited?: T;
      call?: {callee: T; thisValue: T; args: T; enter?: true; sourceReference?: T; frame?: T; consumer?: T; tail?: true; getter?: true; property?: T; proxyTarget?: T};
      closeCompletion?: Omit<CompletionResult, "value" | "node" | "stackFrames" | "tailCall"> & {value: T; stackFrames?: string[]};
      async: boolean; value: T; current: T; index: number; scope: S; iterator: I }
  | { kind: "for-in"; phase?: "keys" | "check" | "left" | "body"; object: T; keys: string[]; index: number; scope: S; traversal?: T; call?: SavedCall<T> }
  | { kind: "for"; phase: "init" | "test" | "body" | "update" | "dispose"; loopScope: S; activeScope: S }
  | ({ kind: "binary"; left: T; frame?: T } & BinaryConversionState<T>)
  | { kind: "dynamic-import"; source: T; phase?: "specifier" | "with" | "attributes" | "load"; entries?: Array<[string, string]>;
      options?: T; specifier?: string; attributes?: T; frame?: T; capability?: {promise: T; resolve: T; reject: T} }
  | ({ kind: "identifier-assignment"; current: T; frame?: T; referenceKind?: "binding" | "object" | "unresolvable"; referenceScope?: S; referenceObject?: T } & BinaryConversionState<T>)
  | { kind: "member"; object: T; superReceiver?: T; property?: T; frame?: T }
  | ({ kind: "member-assignment"; object: T; property: T; current: T; frame?: T; key?: T; superReceiver?: T; privateName?: string } & BinaryConversionState<T>)
  | { kind: "template"; prefix: string; index: number; phase?: "string" | "append"; value?: T; conversion?: PrimitiveConversionState<T>; call?: SavedCall<T> }
  | { kind: "object"; value: T; index: number; key?: T; phase?: "key-convert" | "key-admit"; conversion?: PrimitiveConversionState<T>; call?: SavedCall<T>; current?: T; lookup?: {value?: T; depth?: number} }
  | { kind: "call" | "new" | "tagged"; callee: T; thisValue: T; args: T; index: number; enter?: true; phase?: "admit"; current?: T; sourceReference?: T; frame?: T; consumer?: T; tail?: true; constructThis?: T; construction?: T; fieldYield?: number }
  | { kind: "array-call"; target: T; method: string; args: T; index: number; phase?: "admit"; current?: T; frame?: T }
  | { kind: "array"; values: T; index: number; phase?: "admit"; current?: T };

export function mapUpdateExpression<T, U, S, R>(state: Extract<GeneratorExpressionState<T, S>, {kind: "update"}>,
  map: (value: T, field?: "construction") => U, scope: (value: S) => R): Extract<GeneratorExpressionState<U, R>, {kind: "update"}> {
  return {kind: "update", referenceKind: state.referenceKind, current: map(state.current),
    ...(state.phase === undefined ? {} : {phase: state.phase, index: state.index}),
    ...(state.referenceScope === undefined ? {} : {referenceScope: scope(state.referenceScope)}),
    ...(state.referenceKind === "binding" ? {} : {object: map(state.object!)}),
    ...(Object.hasOwn(state, "property") ? {property: map(state.property!)} : {}),
    ...(Object.hasOwn(state, "superReceiver") ? {superReceiver: map(state.superReceiver!)} : {}),
    ...(state.privateName === undefined ? {} : {privateName: state.privateName}),
    ...(state.frame === undefined ? {} : {frame: map(state.frame), value: map(state.value!)}),
    ...(state.conversion === undefined ? {} : {conversion: {...state.conversion, hook: map(state.conversion.hook),property: state.conversion.property === undefined ? undefined : map(state.conversion.property)}}),
    ...(state.call === undefined ? {} : {call: mapSavedCall(state.call, map)})};
}

export function mapBindingExpression<T, U, S, R>(state: Extract<GeneratorExpressionState<T, S>, {kind: "binding"}>,
  map: (value: T, field?: "construction") => U, scope: (value: S) => R): Extract<GeneratorExpressionState<U, R>, {kind: "binding"}> {
  return {kind: "binding", phase: state.phase, lookupPhase: state.lookupPhase, scope: scope(state.scope),
    ...(state.globalEnvironment === undefined ? {} : {globalEnvironment: scope(state.globalEnvironment)}),
    ...(Object.hasOwn(state, "unscopables") ? {unscopables: map(state.unscopables!)} : {}),
    ...(state.referenceKind === undefined ? {} : {referenceKind: state.referenceKind}),
    ...(state.referenceScope === undefined ? {} : {referenceScope: scope(state.referenceScope)}),
    ...(state.referenceKind !== "object" ? {} : {object: map(state.object!), withEnvironment: state.withEnvironment}),
    ...(state.frame === undefined ? {} : {frame: map(state.frame)})};
}

export function mapImportExpression<T, U>(state: Extract<GeneratorExpressionState<T>, {kind: "dynamic-import"}>,
  map: (value: T) => U): Extract<GeneratorExpressionState<U>, {kind: "dynamic-import"}> {
  return {kind: "dynamic-import", source: map(state.source),
    ...(state.entries === undefined ? {} : {entries: state.entries.map(([key, value]) => [key, value])}),
    ...(state.phase === undefined ? {} : {phase: state.phase, options: map(state.options!), frame: map(state.frame!),
      capability: {promise: map(state.capability!.promise), resolve: map(state.capability!.resolve), reject: map(state.capability!.reject)}}),
    ...(state.specifier === undefined ? {} : {specifier: state.specifier}),
    ...(Object.hasOwn(state, "attributes") ? {attributes: map(state.attributes!)} : {})};
}
