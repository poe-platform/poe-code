import type {SandboxClosure, SandboxValue} from "./values.js";
import {mapSavedCall, type IteratorConsumerState} from "./iterator-consumer-state.js";
import type {PrimitiveConversionState} from "./string-coercion.js";

export const nativeStringPaths = {
  "object-to-string": ["Object", "prototype", "toString"],
  "array-to-string": ["Array", "prototype", "toString"],
  "array-join": ["Array", "prototype", "join"],
  "date-to-primitive": ["Date", "prototype", {symbol: "toPrimitive"}],
  "regexp-flags": ["RegExp", "prototype", "flags", "get"],
  "regexp-to-string": ["RegExp", "prototype", "toString"]
} as const;
export type NativeStringMethod = keyof typeof nativeStringPaths;
export type NativeStringFrame<T = SandboxValue> = {
  method: NativeStringMethod;
  phase: "init" | "array" | "probe" | "tag" | "method" | "invoke" | "length" | "length-number" | "separator" | "separator-admit" | "value-admit" | "append" | "step" | "read" | "value" | "source" | "source-string" | "source-admit" | "flags" | "flags-string" | "flags-admit" | "finish" | "conversion";
  receiver: T; value: T; text: string; separator: string; index: number; length: number;
  property?: T;
  conversion?: PrimitiveConversionState<T>;
  call?: IteratorConsumerState<T>["call"];
};
export const nativeStringMethods = new WeakMap<SandboxClosure, NativeStringMethod>();
export const nativeStringFrames = new WeakSet<object>();
export function createNativeStringFrame(method: NativeStringMethod, receiver: SandboxValue): NativeStringFrame {
  const frame: NativeStringFrame = {method, phase: "init", receiver, value: undefined, text: "", separator: "", index: 0, length: 0};
  nativeStringFrames.add(frame);
  return frame;
}
export function mapNativeStringFrame<T, U>(frame: NativeStringFrame<T>, map: (value: T, field?: "construction") => U): NativeStringFrame<U> {
  const {call, conversion, property, ...data} = frame;
  return {...data, receiver: map(frame.receiver), value: map(frame.value),
    ...(property === undefined ? {} : {property: map(property)}),
    ...(conversion === undefined ? {} : {conversion: {...conversion, hook: map(conversion.hook),property: conversion.property === undefined ? undefined : map(conversion.property)}}),
    ...(call === undefined ? {} : {call: mapSavedCall(call, map)})};
}
