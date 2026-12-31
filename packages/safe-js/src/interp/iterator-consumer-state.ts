import type {PrimitiveConversionState} from "./string-coercion.js";
import type {SandboxClosure, SandboxValue} from "./values.js";

export type SavedCall<T = SandboxValue> = {callee: T; thisValue: T; args: T; enter?: true; sourceReference?: T; frame?: T; consumer?: T; tail?: true; getter?: true; property?: T; proxyTarget?: T; construct?: true; newTarget?: T; constructThis?: T; construction?: T};
export function mapSavedCall<T,U>(call: SavedCall<T>, map:(value:T, field?: "construction")=>U):SavedCall<U> {
  return {callee:map(call.callee),thisValue:map(call.thisValue),args:map(call.args),
    ...(call.enter ? {enter:true as const}:{}),
    ...(call.tail ? {tail:true as const}:{}),...(call.getter ? {getter:true as const}:{}),...(call.construct ? {construct:true as const}:{}),
    ...(call.sourceReference === undefined ? {} : {sourceReference: map(call.sourceReference)}),
    ...(call.frame === undefined ? {}:{frame:map(call.frame)}),
    ...(call.consumer === undefined ? {}:{consumer:map(call.consumer)}),
    ...(call.property === undefined ? {}:{property:map(call.property)}),
    ...(call.proxyTarget === undefined ? {}:{proxyTarget:map(call.proxyTarget)}),
    ...(call.newTarget === undefined ? {}:{newTarget:map(call.newTarget)}),
    ...(call.constructThis === undefined ? {}:{constructThis:map(call.constructThis)}),
    ...(call.construction === undefined ? {}:{construction:map(call.construction, "construction")})};
}

export type IteratorConsumerMethod = "toArray" | "reduce" | "forEach" | "some" | "every" | "find" | "includes" | "join";
export type IteratorConsumerState<T = SandboxValue> = {
  method: IteratorConsumerMethod;
  phase: "validate" | "separator" | "join-value" | "next-method" | "next" | "done" | "value" | "callback" | "close-method" | "close";
  receiver: T; callback: T; next: T; result: T; value: T; accumulator: T; values: T; closeMethod: T; completion: T;
  initialized: boolean; throwing: boolean; index: number;
  visited?: true;
  property?: T;
  conversion?: PrimitiveConversionState<T>;
  call?: SavedCall<T>;
};
export const iteratorConsumerMethods = new WeakMap<SandboxClosure, IteratorConsumerMethod>();
export const iteratorConsumerStates = new WeakSet<object>();

export function createIteratorConsumerState(method: IteratorConsumerMethod, receiver: SandboxValue, args: readonly SandboxValue[]): IteratorConsumerState {
  const state: IteratorConsumerState = {method, phase: "validate", receiver, callback: args[0], next: undefined,
    result: undefined, value: undefined, accumulator: args[1], values: [], closeMethod: undefined, completion: undefined,
    initialized: method !== "reduce" || args.length > 1, throwing: false, index: 0};
  iteratorConsumerStates.add(state);
  return state;
}

export function mapIteratorConsumerState<T, U>(state: IteratorConsumerState<T>, map: (value: T, field?: "construction") => U): IteratorConsumerState<U> {
  const {call, conversion, property, ...data} = state;
  return {...data, receiver: map(state.receiver), callback: map(state.callback), next: map(state.next),
    result: map(state.result), value: map(state.value), accumulator: map(state.accumulator), values: map(state.values),
    closeMethod: map(state.closeMethod), completion: map(state.completion),
    ...(property === undefined ? {} : {property: map(property)}),
    ...(conversion === undefined ? {} : {conversion: {...conversion, hook: map(conversion.hook),property: conversion.property === undefined ? undefined : map(conversion.property)}}),
    ...(call === undefined ? {} : {call: mapSavedCall(call, map)})};
}
